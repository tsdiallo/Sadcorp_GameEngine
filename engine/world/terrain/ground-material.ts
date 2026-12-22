import {
  Color,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  MathUtils,
  MeshStandardNodeMaterial,
  RepeatWrapping,
} from 'three/webgpu';
import {
  attribute,
  cameraPosition,
  cameraViewMatrix,
  float,
  mix,
  normalWorldGeometry,
  positionWorld,
  smoothstep,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { surfaceTexture, type SurfaceKind } from '../../render/surface-maps.ts';
import { createRandom } from '../random.ts';

export interface GroundColors {
  readonly grassColor: string;
  readonly earthColor: string;
  readonly rockColor: string;
}

const NOISE_SIZE = 256;

/** Bruit répétable, lu à plusieurs échelles : aucun fichier à télécharger. */
function createNoiseTexture(anisotropy: number): DataTexture {
  const data = new Uint8Array(NOISE_SIZE * NOISE_SIZE * 4);
  const random = createRandom(11);
  const layers = [8, 16, 32, 64, 128].map((cells) => ({
    cells,
    values: Float32Array.from({ length: cells * cells }, random),
  }));
  const { lerp, smoothstep: ease } = MathUtils;
  for (let y = 0; y < NOISE_SIZE; y += 1) {
    for (let x = 0; x < NOISE_SIZE; x += 1) {
      let [sum, weight] = [0, 0];
      layers.forEach(({ cells, values }, octave) => {
        const [u, v] = [(x / NOISE_SIZE) * cells, (y / NOISE_SIZE) * cells];
        const [iu, iv] = [Math.floor(u), Math.floor(v)];
        const [fu, fv] = [ease(u - iu, 0, 1), ease(v - iv, 0, 1)];
        const at = (a: number, b: number) => values[((iv + b) % cells) * cells + ((iu + a) % cells)]!;
        const share = 0.6 ** octave;
        sum += share * lerp(lerp(at(0, 0), at(1, 0), fu), lerp(at(0, 1), at(1, 1), fu), fv);
        weight += share;
      });
      const value = Math.round((sum / weight) * 255);
      data.set([value, value, value, 255], (y * NOISE_SIZE + x) * 4);
    }
  }
  const map = new DataTexture(data, NOISE_SIZE, NOISE_SIZE);
  map.wrapS = map.wrapT = RepeatWrapping;
  map.magFilter = LinearFilter;
  map.minFilter = LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.anisotropy = anisotropy;
  map.needsUpdate = true;
  return map;
}

/**
 * Herbe, terre et roche mélangées selon les attributs `cover` et `pathOffset` du relief.
 * `detailed` double les motifs du sol pour casser leur répétition.
 */
export function createGroundMaterial(detailed: boolean, hasPath: boolean) {
  const colors = { grassColor: uniform(new Color()), earthColor: uniform(new Color()), rockColor: uniform(new Color()) };
  const grain = createNoiseTexture(detailed ? 8 : 1);
  const place = positionWorld.xz;
  const broad = texture(grain, place.mul(0.011)).r;
  const medium = texture(grain, place.mul(0.083)).r;
  const fine = texture(grain, place.mul(0.61)).r;
  // Strates de la roche : lues à la verticale, sinon elles s'étirent dans la pente.
  const strata = texture(grain, positionWorld.xy.mul(0.05).add(positionWorld.zy.mul(0.05))).r;

  // Le bruit déchire la frontière entre deux sols : pas de fondu flou de la taille d'une maille.
  const cover = attribute<'vec2'>('cover', 'vec2');
  const ragged = medium.mul(0.6).add(fine.mul(0.4)).sub(0.5);
  const edge = (amount: typeof broad) => smoothstep(0.3, 0.7, amount.add(ragged.mul(1.1)));
  const rock = edge(cover.x).mul(smoothstep(0.02, 0.15, cover.x));
  const earth = edge(cover.y).mul(smoothstep(0.02, 0.15, cover.y));

  let ruts = float(0) as unknown as typeof broad;
  if (hasPath) {
    const offset = attribute<'float'>('pathOffset', 'float').abs();
    const rut = (at: number) => smoothstep(0.55, 0.1, offset.add(broad.sub(0.5).mul(0.9)).sub(at).abs());
    ruts = rut(0.85).max(rut(2.3).mul(0.6)) as unknown as typeof broad;
  }

  const patches = smoothstep(0.3, 0.7, broad.mul(0.6).add(medium.mul(0.4)));
  const grassTone = mix(vec3(0.72, 0.8, 0.7), vec3(1.12, 1.06, 1), patches).mul(colors.grassColor);
  const earthTone = colors.earthColor.mul(mix(float(0.82), float(1.15), medium)).mul(mix(float(1), float(0.68), ruts));
  const rockTone = colors.rockColor.mul(mix(float(0.7), float(1.2), strata));

  // Normale, rugosité et creux de chaque matière, vus de dessus : le relief dépasse rarement 35° de pente.
  const read = (kind: SurfaceKind, size: number) => texture(surfaceTexture(kind, detailed), place.div(size));
  const soil = read('soil', 1.7);
  const stone = read('rock', 4.3);
  let ground = mix(soil, stone, rock);
  if (detailed) {
    // Même terre à une autre échelle, tournée d'un quart de tour, relief compris : casse la répétition au loin.
    const turned = texture(surfaceTexture('soil', true), vec2(place.y, place.x.negate()).div(7.9));
    const wide = vec4(turned.y.oneMinus(), turned.x, turned.zw);
    ground = mix(mix(soil, wide, 0.45), stone, rock);
  }
  // Au loin, le motif devient une trame régulière : seules restent les grandes teintes.
  const near = smoothstep(25, 90, positionWorld.distance(cameraPosition)).oneMinus();
  const bend = ground.xy.mul(255 / 127).sub(128 / 127).mul(near);
  const hollow = mix(float(0.75), smoothstep(0.05, 0.6, ground.w), near);
  // La terre tassée des ornières brille un peu dans un soleil rasant, et ses mottes sont écrasées.
  const relief = mix(float(1.15), float(0.55), ruts);
  const rough = mix(float(0.93), float(0.72), ruts.mul(earth)).add(ground.z.sub(0.5).mul(0.24));

  const material = new MeshStandardNodeMaterial();
  material.colorNode = mix(mix(grassTone, earthTone, earth), rockTone, rock)
    .mul(fine.mul(0.35).add(0.82))
    .mul(mix(float(0.72), float(1.08), hollow));
  material.normalNode = cameraViewMatrix.transformDirection(
    normalWorldGeometry.add(vec3(bend.x, 0, bend.y).mul(relief)).normalize(),
  );
  material.roughnessNode = rough.clamp(0.3, 1);
  material.aoNode = mix(float(0.6), float(1), hollow);
  return {
    material,
    tune(next: GroundColors) {
      for (const name of ['grassColor', 'earthColor', 'rockColor'] as const) colors[name].value.set(next[name]);
    },
    dispose() {
      material.dispose();
      grain.dispose();
    },
  };
}
