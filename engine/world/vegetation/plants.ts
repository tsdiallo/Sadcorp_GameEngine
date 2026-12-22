import { BufferGeometry, Color, Float32BufferAttribute, Vector3 } from 'three/webgpu';
import { createRandom } from '../random.ts';
import type { Habitat } from './placement.ts';

/** Une espèce de plante : ses modèles, du plus détaillé au plus simple, et où elle pousse. */
export interface PlantSpecies {
  readonly name: string;
  /** Au moins deux niveaux. Attributs requis : `position`, `normal`, `color`. Base en y = 0. */
  readonly lods: readonly [BufferGeometry, BufferGeometry, ...BufferGeometry[]];
  /** Distance où chaque niveau laisse la place au suivant, en mètres. Un de moins que `lods`. */
  readonly lodDistances: readonly number[];
  /** Distance d'affichage maximale au palier `high`, en mètres. */
  readonly viewDistance: number;
  /** Part du budget d'instances du palier. */
  readonly share: number;
  readonly habitat: Habitat;
  /** Balancement du sommet dans le vent, en mètres. */
  readonly sway: number;
  /** Nombre de niveaux de détail qui projettent une ombre, à partir du plus détaillé. */
  readonly shadowLods: number;
  /** La base prend la couleur du sol : l'espèce s'y fond de loin. */
  readonly blendsWithGround?: boolean;
  /** Part de la lumière du soleil qui traverse les feuilles, de 0 à 1. */
  readonly translucency?: number;
}

type Point = readonly [x: number, y: number, z: number];

class Shape {
  readonly #positions: number[] = [];
  readonly #normals: number[] = [];
  readonly #colors: number[] = [];

  triangle(points: readonly [Point, Point, Point], normals: readonly [Point, Point, Point], color: Color, shades = [1, 1, 1]) {
    points.forEach((point, i) => {
      this.#positions.push(...point);
      this.#normals.push(...normals[i]!);
      const shade = shades[i]!;
      this.#colors.push(color.r * shade, color.g * shade, color.b * shade);
    });
  }

  /** Branche ou tronc : cône tronqué entre deux points. */
  limb(from: Vector3, to: Vector3, radius: number, tip: number, sides: number, color: Color) {
    const axis = to.clone().sub(from).normalize();
    const side = new Vector3(axis.y, -axis.x, 0.01).normalize();
    const other = axis.clone().cross(side);
    const ring = (center: Vector3, reach: number, k: number) => {
      const angle = (k / sides) * Math.PI * 2;
      const normal = side.clone().multiplyScalar(Math.cos(angle)).addScaledVector(other, Math.sin(angle));
      return [center.clone().addScaledVector(normal, reach).toArray(), normal.toArray()] as const;
    };
    for (let k = 0; k < sides; k += 1) {
      const [[a, na], [b, nb]] = [ring(from, radius, k), ring(from, radius, k + 1)];
      const [[c, nc], [d, nd]] = [ring(to, tip, k + 1), ring(to, tip, k)];
      this.triangle([a, b, c], [na, nb, nc], color);
      this.triangle([a, c, d], [na, nc, nd], color);
    }
  }

  /** Feuillage : petits losanges sur un ellipsoïde, éclairés comme un seul volume. */
  foliage(center: Vector3, reach: Vector3, leaves: number, leafSize: number, color: Color, random: () => number) {
    for (let i = 0; i < leaves; i += 1) {
      const y = 1 - 2 * ((i + 0.5) / leaves);
      const around = i * 2.399963 + random() * 0.6; // Angle d'or : répartition sans trou.
      const flat = Math.sqrt(1 - y * y);
      const out = new Vector3(Math.cos(around) * flat, y, Math.sin(around) * flat);
      const at = out.clone().multiply(reach).multiplyScalar(0.72 + 0.3 * random()).add(center);
      const normal = out.clone().divide(reach).normalize().add(new Vector3(0, 0.35, 0)).normalize().toArray();
      const across = new Vector3(random() - 0.5, random() - 0.5, random() - 0.5).cross(out).normalize();
      const along = across.clone().cross(out).addScaledVector(out, random() - 0.5).normalize();
      const size = leafSize * (0.7 + 0.6 * random());
      const corner = (u: number, v: number) => at.clone().addScaledVector(across, u * size).addScaledVector(along, v * size).toArray();
      const [a, b, c, d] = [corner(-0.6, 0), corner(0, -1), corner(0.6, 0), corner(0, 1)];
      // Plus sombre en bas et au cœur : la masse se lit sans calcul d'occlusion.
      const shade = (0.62 + 0.38 * (y * 0.5 + 0.5)) * (0.85 + 0.3 * random());
      this.triangle([a, b, c], [normal, normal, normal], color, [shade, shade, shade]);
      this.triangle([a, c, d], [normal, normal, normal], color, [shade, shade, shade]);
    }
  }

  build(): BufferGeometry {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(this.#positions, 3));
    geometry.setAttribute('normal', new Float32BufferAttribute(this.#normals, 3));
    geometry.setAttribute('color', new Float32BufferAttribute(this.#colors, 3));
    geometry.computeBoundingBox();
    return geometry;
  }
}

function createGrassTuft(blades: number, isDetailed: boolean, widthScale: number, color: Color): BufferGeometry {
  const random = createRandom(5);
  const shape = new Shape();
  for (let i = 0; i < blades; i += 1) {
    const [angle, spread, lean] = [random() * Math.PI * 2, 0.34 * Math.sqrt(random()), 0.1 + 0.3 * random()];
    const height = 0.38 + 0.34 * random();
    const width = 0.02 * widthScale;
    const [dx, dz] = [Math.sin(angle), Math.cos(angle)];
    const turn = random() * Math.PI * 2;
    const [x, z] = [Math.sin(turn) * spread, Math.cos(turn) * spread];
    const at = (t: number, side: number): Point => {
      const bend = lean * t * t;
      const reach = width * (1 - t) * side;
      return [x + dx * bend + dz * reach, height * t * (1 - 0.15 * t), z + dz * bend - dx * reach];
    };
    // Normales vers le haut : la touffe prend la lumière d'un bloc, sans scintiller.
    const normal = new Vector3(dx * 0.35, 1, dz * 0.35).normalize().toArray();
    const normals = [normal, normal, normal] as const;
    if (isDetailed) {
      shape.triangle([at(0, 1), at(0, -1), at(0.5, 1)], normals, color);
      shape.triangle([at(0.5, 1), at(0, -1), at(0.5, -1)], normals, color);
      shape.triangle([at(0.5, 1), at(0.5, -1), at(1, 0)], normals, color);
    } else shape.triangle([at(0, 1), at(0, -1), at(1, 0)], normals, color);
  }
  return shape.build();
}

function createBush(leaves: number, leafSize: number, color: Color): BufferGeometry {
  const random = createRandom(21);
  const shape = new Shape();
  const lobes = [[0, 0.42, 0, 0.62, 0.46], [0.42, 0.3, 0.2, 0.42, 0.34], [-0.36, 0.28, -0.26, 0.44, 0.32]] as const;
  for (const [x, y, z, wide, tall] of lobes) {
    const share = Math.round(leaves * (x === 0 ? 0.5 : 0.25));
    shape.foliage(new Vector3(x, y, z), new Vector3(wide, tall, wide), share, leafSize, color, random);
  }
  return shape.build();
}

/** Arbre de savane : tronc penché, branches ouvertes, couronne en plateaux. */
function createTree(leaves: number, leafSize: number, sides: number, color: Color): BufferGeometry {
  const random = createRandom(33);
  const shape = new Shape();
  const bark = new Color('#5d4632');
  const [foot, fork] = [new Vector3(0, -0.2, 0), new Vector3(0.28, 1.9, 0.1)];
  shape.limb(foot, fork, 0.2, 0.13, sides, bark);
  const crowns = [
    [0.2, 4.15, 0.1, 1.75, 0.55], [1.55, 3.55, 0.55, 1.3, 0.42], [-1.25, 3.5, 0.75, 1.25, 0.4], [0.15, 3.3, -1.45, 1.2, 0.4],
  ] as const;
  for (const [x, y, z, wide, tall] of crowns) {
    shape.limb(fork, new Vector3(x * 0.8, y - 0.1, z * 0.8), 0.09, 0.03, Math.max(3, sides - 3), bark);
    shape.foliage(new Vector3(x, y, z), new Vector3(wide, tall, wide), Math.round(leaves / 4), leafSize, color, random);
  }
  return shape.build();
}

/** Végétation de steppe sèche : herbe dorée, buissons et arbres de savane, entièrement générés. */
export function createSteppePlants(): readonly PlantSpecies[] {
  const [straw, sage, leaf] = [new Color('#d8b766'), new Color('#80803f'), new Color('#6d7434')];
  const anywhere = [-1000, 1000] as const;
  return [
    {
      name: 'arbre',
      lods: [createTree(420, 0.26, 7, leaf), createTree(110, 0.5, 4, leaf)],
      lodDistances: [45],
      viewDistance: 185,
      share: 0.015,
      habitat: { slope: [0, 20], height: anywhere, clearance: 9, clump: 0.9, scale: [0.8, 1.5] },
      sway: 0.12,
      translucency: 0.45,
      shadowLods: 2,
    },
    {
      name: 'buisson',
      lods: [createBush(150, 0.15, sage), createBush(36, 0.3, sage)],
      lodDistances: [30],
      viewDistance: 110,
      share: 0.065,
      habitat: { slope: [0, 28], height: anywhere, clearance: 5.6, clump: 0.7, scale: [0.6, 1.6] },
      sway: 0.05,
      translucency: 0.4,
      shadowLods: 1,
    },
    {
      name: 'herbe',
      lods: [createGrassTuft(16, true, 1, straw), createGrassTuft(7, false, 2.1, straw)],
      lodDistances: [22],
      viewDistance: 90,
      share: 0.92,
      habitat: { slope: [0, 34], height: anywhere, clearance: 4.1, clump: 0.35, scale: [0.7, 1.5] },
      sway: 0.16,
      translucency: 0.7,
      shadowLods: 0,
      blendsWithGround: true,
    },
  ];
}
