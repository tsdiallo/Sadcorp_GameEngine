import {
  Color,
  DoubleSide,
  DynamicDrawUsage,
  Frustum,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshStandardNodeMaterial,
  Sphere,
  Vector3,
  type PerspectiveCamera,
} from 'three/webgpu';
import {
  attribute,
  cameraPosition,
  cameraViewMatrix,
  distance,
  float,
  mix,
  normalGeometry,
  normalViewGeometry,
  positionGeometry,
  positionLocal,
  smoothstep,
  time,
  uniform,
  vec3,
  vec4,
} from 'three/tsl';
import { sampleSurface } from '../../render/surface-material.ts';
import { setTranslucency } from '../../render/sun-light.ts';
import type { QualitySettings } from '../../gpu/quality.ts';
import type { Terrain } from '../terrain/terrain.ts';
import { growCell, type Clearing, type PlantCell } from './placement.ts';
import type { PlantSpecies } from './plants.ts';

/** Zone circulaire à densité propre. */
export interface VegetationZone {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  /** 0 = clairière, 1 = pleine densité ; jusqu'à 3 pour un fourré. */
  readonly density: number;
}

export interface VegetationSettings {
  readonly seed: number;
  /** De 0 à 1, par rapport au budget du palier GPU. */
  readonly density: number;
  /** Force du vent, de 0 à 1 et plus. */
  readonly wind: number;
  /** Couleur du sol, reprise à la base de l'herbe. */
  readonly groundColor: string;
  /** Zones qui remplacent `density` ; la dernière de la liste gagne. */
  readonly zones: readonly VegetationZone[];
}

export interface VegetationOptions {
  readonly species: readonly PlantSpecies[];
  readonly settings?: Partial<VegetationSettings>;
  /** Zones laissées nues : rochers, bâtiments. */
  readonly clearings?: readonly Clearing[];
}

export const VEGETATION_DEFAULTS: VegetationSettings = { seed: 1, density: 1, wind: 0.5, groundColor: '#a08a4a', zones: [] };

const CELLS_ACROSS = 6; // cellules entre la caméra et la distance d'affichage
const VIEW_SHARE = 0.25; // part d'un cercle que voit une caméra courante, marges comprises
const FULL_REACH = 0.3; // part de la distance d'affichage où aucune plante n'est encore éclaircie
const MOVE_STEP = 0.6; // m : en deçà, le tri précédent reste valable
const TURN_STEP = 0.02; // rad
const UNSEEN_MARGIN = 20; // m : relief et arbres d'une cellule pas encore semée
const SHADOW_REACH = 28; // m : longueur d'ombre prise en compte hors champ

interface Layer {
  readonly species: PlantSpecies;
  readonly index: number;
  readonly meshes: readonly InstancedMesh[];
  readonly material: MeshStandardNodeMaterial;
  /** Carré de la distance où finit chaque niveau de détail. */
  readonly ends: readonly number[];
  readonly view: number;
  readonly cellSize: number;
  readonly budget: number;
  readonly tallest: number;
  readonly cells: Map<string, PlantCell>;
}

/**
 * Plantes instanciées. Le terrain est découpé en cellules, semées à la première approche. À chaque
 * mouvement de caméra, seules les plantes visibles sont recopiées vers le GPU : un appel de dessin par
 * espèce et par niveau de détail, quel que soit le nombre de plantes.
 */
export class Vegetation {
  /** Ajouté à la scène par `context.createVegetation`. */
  readonly object = new Group();
  readonly #terrain: Terrain;
  #clearings: readonly Clearing[];
  readonly #sunDirection: () => Readonly<Vector3> | null;
  readonly #layers: readonly Layer[];
  readonly #wind = uniform(0);
  readonly #groundColor = uniform(new Color());
  #settings: VegetationSettings;
  #terrainVersion: number;
  #instances = 0;
  #isStale = true;

  readonly #frustum = new Frustum();
  readonly #matrix = new Matrix4();
  readonly #sphere = new Sphere();
  readonly #forward = new Vector3();
  readonly #lastForward = new Vector3();
  readonly #lastPosition = new Vector3();
  #lastProjection = 0;

  /** @internal Utiliser `context.createVegetation`. */
  constructor(
    terrain: Terrain,
    quality: QualitySettings,
    { species, settings, clearings = [] }: VegetationOptions,
    sunDirection: () => Readonly<Vector3> | null,
  ) {
    this.#terrain = terrain;
    this.#terrainVersion = terrain.version;
    this.#clearings = clearings;
    this.#sunDirection = sunDirection;
    this.#settings = { ...VEGETATION_DEFAULTS, ...settings };
    this.#layers = species.map((entry, index) => this.#createLayer(entry, index, quality));
    this.#applyLook();
  }

  /** Nombre de plantes envoyées au GPU pour l'image en cours, tous niveaux confondus. */
  get instances(): number {
    return this.object.visible ? this.#instances : 0;
  }

  /** Change la densité, la graine ou l'aspect en direct. */
  tune(settings: Partial<VegetationSettings>): void {
    const before = this.#settings;
    this.#settings = { ...before, ...settings };
    this.#applyLook();
    const { seed, density, zones } = this.#settings;
    const hasMovedZone = JSON.stringify(zones) !== JSON.stringify(before.zones);
    if (seed !== before.seed || density !== before.density || hasMovedZone) this.#forget();
  }

  /** Remplace les zones laissées nues sous le décor, par exemple une fois ce décor posé. */
  keepClear(clearings: readonly Clearing[]): void {
    this.#clearings = clearings;
    this.#forget();
  }

  /** @internal Trie les plantes visibles. Appelé par le moteur avant chaque image. */
  update(camera: PerspectiveCamera): void {
    if (this.#terrain.version !== this.#terrainVersion) {
      this.#terrainVersion = this.#terrain.version;
      this.#forget();
    }
    camera.updateMatrixWorld();
    camera.getWorldDirection(this.#forward);
    const projection = camera.projectionMatrix.elements[0]! * 1000 + camera.projectionMatrix.elements[5]!;
    if (
      !this.#isStale &&
      projection === this.#lastProjection &&
      camera.position.distanceTo(this.#lastPosition) < MOVE_STEP &&
      this.#forward.angleTo(this.#lastForward) < TURN_STEP
    ) {
      return;
    }
    this.#isStale = false;
    this.#lastProjection = projection;
    this.#lastPosition.copy(camera.position);
    this.#lastForward.copy(this.#forward);
    this.#matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.#frustum.setFromProjectionMatrix(this.#matrix, camera.coordinateSystem);
    this.#instances = this.#layers.reduce((total, layer) => total + this.#fill(layer, camera.position), 0);
  }

  /** @internal Les modèles des espèces restent au jeu, qui peut les réutiliser. */
  dispose(): void {
    for (const { meshes, material } of this.#layers) {
      for (const mesh of meshes) {
        mesh.geometry.dispose();
        mesh.dispose();
      }
      material.dispose();
    }
    this.object.removeFromParent();
  }

  #applyLook(): void {
    this.#wind.value = this.#settings.wind;
    this.#groundColor.value.set(this.#settings.groundColor);
  }

  #forget(): void {
    for (const { cells } of this.#layers) cells.clear();
    this.#isStale = true;
  }

  #createLayer(species: PlantSpecies, index: number, quality: QualitySettings): Layer {
    const { lods, lodDistances, viewDistance, share, habitat, shadowLods } = species;
    if (lodDistances.length !== lods.length - 1) {
      throw new RangeError(`Espèce « ${species.name} » : ${lods.length - 1} distance(s) de LOD attendue(s)`);
    }
    const view = viewDistance * quality.vegetationDistance;
    const budget = Math.round(quality.vegetationInstances * share);
    const height = Math.max(...lods.map((geometry) => (geometry.boundingBox ?? geometry.computeBoundingBox(), geometry.boundingBox!.max.y)));
    const material = this.#createMaterial(species, height, view);
    const meshes = lods.map((lod, level) => {
      const geometry = lod.clone();
      const traits = new InstancedBufferAttribute(new Float32Array(budget * 2), 2);
      traits.setUsage(DynamicDrawUsage);
      geometry.setAttribute('traits', traits);
      const mesh = new InstancedMesh(geometry, material, budget);
      mesh.name = `${species.name}_LOD${level}`;
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      mesh.count = 0;
      mesh.frustumCulled = false; // Le tri par cellule s'en charge.
      mesh.receiveShadow = true;
      mesh.castShadow = level < shadowLods;
      this.object.add(mesh);
      return mesh;
    });
    const ends = [...lodDistances.map((end) => end * quality.vegetationDistance), Infinity].map((end) => end * end);
    const cells = new Map<string, PlantCell>();
    return { species, index, meshes, material, ends, view, cellSize: view / CELLS_ACROSS, budget, tallest: height * habitat.scale[1], cells };
  }

  #createMaterial(species: PlantSpecies, height: number, view: number): MeshStandardNodeMaterial {
    const material = new MeshStandardNodeMaterial({ side: DoubleSide });
    const traits = attribute<'vec2'>('traits', 'vec2');
    const rise = positionGeometry.y.div(height).clamp(0, 1);

    const gust = time.mul(1.9).add(positionLocal.x.mul(0.35)).add(positionLocal.z.mul(0.22));
    const push = gust.sin().add(gust.mul(0.37).sin()).add(0.6).mul(rise.mul(rise)).mul(this.#wind).mul(species.sway);
    const swayed = positionLocal.add(vec3(push, 0, push.mul(0.6)));
    // Chaque plante rentre dans le sol avant sa distance limite : rien n'apparaît d'un coup.
    const reach = traits.y.mul(view);
    const away = distance(positionLocal.xz, cameraPosition.xz);
    const sunk = smoothstep(reach.mul(0.86), reach.mul(0.98), away).mul(height * species.habitat.scale[1] + 0.1);
    material.positionNode = swayed.sub(vec3(0, sunk, 0));
    // Dans la passe d'ombre, `cameraPosition` est le soleil : la distance n'y a pas de sens.
    material.castShadowPositionNode = swayed;

    const plant = attribute<'vec3'>('color', 'vec3').mul(mix(float(0.78), float(1.22), traits.x));
    material.colorNode = species.blendsWithGround
      ? mix(this.#groundColor.mul(0.7), plant, smoothstep(0, 0.75, rise))
      : plant;
    // Même normale sur les deux faces : une feuille vue de dos ne devient pas noire.
    const fibers = sampleSurface('wood', positionGeometry.div(0.35), normalGeometry, false);
    material.normalNode = normalViewGeometry.add(cameraViewMatrix.mul(vec4(fibers.bend, 0)).xyz.mul(0.5)).normalize();
    material.roughnessNode = fibers.rough.mul(0.2).add(0.72);
    if (species.translucency) setTranslucency(material, float(species.translucency));
    return material;
  }

  #cell(layer: Layer, column: number, row: number): PlantCell {
    const key = `${column},${row}`;
    let cell = layer.cells.get(key);
    if (!cell) {
      const { species, index, cellSize, view, budget } = layer;
      // Une vue courante remplit le budget à pleine densité ; `budget` reste le plafond dur.
      const perSquareMeter = budget / (Math.PI * view * view * VIEW_SHARE * AVERAGE_KEPT);
      const { seed, density, zones } = this.#settings;
      const triesFor = (share: number) => Math.round(perSquareMeter * cellSize * cellSize * share);
      cell = growCell({
        seed,
        species: index,
        column,
        row,
        size: cellSize,
        tries: triesFor(density),
        habitat: species.habitat,
        limit: this.#terrain.size / 2 - 1,
        sample: (x, z) => this.#terrain.sample(x, z),
        clearings: this.#clearings,
        zones: zones.map(({ x, z, radius, density: share }) => ({ x, z, radius, tries: triesFor(share) })),
      });
      // Rang remplacé par la portée : calculée une fois, puis lue par le tri et par le shader.
      for (let i = 1; i < cell.traits.length; i += 2) cell.traits[i] = reachOf(cell.traits[i]!);
      layer.cells.set(key, cell);
    }
    return cell;
  }

  /** Copie les plantes visibles d'une espèce dans ses maillages, les plus proches d'abord. */
  #fill(layer: Layer, eye: Vector3): number {
    const { cellSize, view, budget, meshes, ends, tallest } = layer;
    const [column, row] = [Math.floor(eye.x / cellSize), Math.floor(eye.z / cellSize)];
    const sun = layer.species.shadowLods > 0 ? this.#sunDirection() : null;
    const near: { cell: PlantCell; distance: number }[] = [];
    const used = new Map<string, PlantCell>();
    let hasPrepared = false;
    for (let r = row - CELLS_ACROSS - 1; r <= row + CELLS_ACROSS + 1; r += 1) {
      for (let c = column - CELLS_ACROSS - 1; c <= column + CELLS_ACROSS + 1; c += 1) {
        const [x, z] = [(c + 0.5) * cellSize, (r + 0.5) * cellSize];
        const away = Math.hypot(x - eye.x, z - eye.z);
        if (away - cellSize * 0.71 > view || Math.max(Math.abs(x), Math.abs(z)) - cellSize / 2 > this.#terrain.size / 2) continue;
        if (!layer.cells.has(`${c},${r}`)) {
          this.#sphere.center.set(x, this.#terrain.height(x, z), z);
          this.#sphere.radius = cellSize * 0.71 + UNSEEN_MARGIN;
          // Une cellule hors champ peut attendre : une seule par tri, pour ne pas figer l'image.
          if (!this.#isSeen(sun, away)) {
            if (hasPrepared) continue;
            hasPrepared = true;
          }
        }
        const cell = this.#cell(layer, c, r);
        used.set(`${c},${r}`, cell);
        if (cell.count === 0) continue;
        const middle = (cell.minY + cell.maxY + tallest) / 2;
        this.#sphere.center.set(x, middle, z);
        this.#sphere.radius = Math.hypot(cellSize * 0.71, middle - cell.minY) + MOVE_STEP + view * TURN_STEP;
        if (this.#isSeen(sun, away)) near.push({ cell, distance: away });
      }
    }
    if (layer.cells.size > used.size * 4) {
      layer.cells.clear();
      for (const [key, cell] of used) layer.cells.set(key, cell);
    }

    near.sort((a, b) => a.distance - b.distance);
    const counts = meshes.map(() => 0);
    let total = 0;
    for (const { cell: { count, matrices, traits } } of near) {
      for (let i = 0; i < count && total < budget; i += 1) {
        const [dx, dy, dz] = [matrices[i * 16 + 12]! - eye.x, matrices[i * 16 + 13]! - eye.y, matrices[i * 16 + 14]! - eye.z];
        const reach = traits[i * 2 + 1]! * view + MOVE_STEP;
        if (dx * dx + dz * dz > reach * reach) continue;
        const squared = dx * dx + dy * dy + dz * dz;
        let level = 0;
        while (squared >= ends[level]!) level += 1;
        const mesh = meshes[level]!;
        const slot = counts[level]!;
        const target = mesh.instanceMatrix.array;
        for (let k = 0; k < 16; k += 1) target[slot * 16 + k] = matrices[i * 16 + k]!;
        const extra = mesh.geometry.attributes.traits!.array;
        extra[slot * 2] = traits[i * 2]!;
        extra[slot * 2 + 1] = traits[i * 2 + 1]!;
        counts[level] = slot + 1;
        total += 1;
      }
    }
    meshes.forEach((mesh, level) => {
      const count = counts[level]!;
      mesh.count = count;
      if (count === 0) return;
      for (const buffer of [mesh.instanceMatrix, mesh.geometry.attributes.traits as InstancedBufferAttribute]) {
        buffer.clearUpdateRanges();
        buffer.addUpdateRange(0, count * buffer.itemSize);
        buffer.needsUpdate = true;
      }
    });
    return total;
  }

  /** Cellule dans le champ, ou dont l'ombre y tombe : un arbre derrière la caméra compte encore. */
  #isSeen(sun: Readonly<Vector3> | null, away: number): boolean {
    if (this.#frustum.intersectsSphere(this.#sphere)) return true;
    if (!sun || away > SHADOW_REACH * 2 + this.#sphere.radius) return false;
    const flat = Math.hypot(sun.x, sun.z) || 1;
    for (let step = 0; step < 2; step += 1) {
      this.#sphere.center.x -= (sun.x / flat) * SHADOW_REACH * 0.5;
      this.#sphere.center.z -= (sun.z / flat) * SHADOW_REACH * 0.5;
      if (this.#frustum.intersectsSphere(this.#sphere)) return true;
    }
    return false;
  }
}

/** Part de la distance d'affichage où une plante disparaît, selon son rang : le semis s'éclaircit au loin. */
const reachOf = (rank: number) => 1 - (1 - FULL_REACH) * rank ** 0.6;
/** Part des plantes gardées en moyenne sur le disque visible, une fois ce semis éclairci. */
const AVERAGE_KEPT = Array.from({ length: 100 }, (_, i) => reachOf((i + 0.5) / 100) ** 2).reduce((sum, value) => sum + value / 100, 0);
