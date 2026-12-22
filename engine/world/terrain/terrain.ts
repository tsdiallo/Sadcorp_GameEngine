import { BufferAttribute, Group, Mesh } from 'three/webgpu';
import type { QualitySettings } from '../../gpu/quality.ts';
import type { Physics, PhysicsBody } from '../../physics/physics.ts';
import { createTerrainGeometry, splitTerrain, type TerrainShape } from './geometry.ts';
import { createGroundMaterial, type GroundColors } from './ground-material.ts';
import { Heightmap, type GroundSample, type ReliefSettings, type TerrainPath } from './heightmap.ts';

export interface TerrainSettings extends ReliefSettings, GroundColors {}

export interface TerrainOptions {
  readonly settings?: Partial<TerrainSettings>;
  /** Chemin à garder praticable. */
  readonly path?: TerrainPath;
  readonly friction?: number;
}

export const TERRAIN_DEFAULTS: TerrainSettings = {
  seed: 1,
  size: 440,
  segments: 180,
  amplitude: 9,
  scale: 70,
  maxSlope: 34,
  rockSlope: 24,
  edgeHeight: 18,
  grassColor: '#a08a4a',
  earthColor: '#9a6a48',
  rockColor: '#8d7a68',
};

const RELIEF: readonly (keyof ReliefSettings)[] = [
  'seed', 'size', 'segments', 'amplitude', 'scale', 'maxSlope', 'rockSlope', 'edgeHeight',
];
const TILE_METERS = 50;
const PATH_LIMIT = 12; // m : au-delà, le shader n'a plus besoin de la distance

/**
 * Terrain généré par une graine : maillage, couleurs et collider exact.
 * Les objets posés dessus ne suivent pas un changement de relief : c'est au jeu de les replacer.
 */
export class Terrain implements TerrainShape {
  /** Ajouté à la scène par `context.createTerrain`. */
  readonly object = new Group();
  readonly #physics: Physics | null;
  readonly #castShadow: boolean;
  readonly #path: TerrainPath | undefined;
  readonly #friction: number;
  readonly #ground: ReturnType<typeof createGroundMaterial>;
  #settings: TerrainSettings;
  #map: Heightmap;
  #body: PhysicsBody | null = null;
  #version = 0;

  /** @internal Utiliser `context.createTerrain`. */
  constructor(physics: Physics | null, quality: QualitySettings, { settings, path, friction = 1 }: TerrainOptions) {
    this.#physics = physics;
    this.#castShadow = quality.tier !== 'low';
    this.#path = path;
    this.#friction = friction;
    this.#settings = { ...TERRAIN_DEFAULTS, ...settings };
    this.#ground = createGroundMaterial(this.#castShadow, path !== undefined);
    this.#ground.tune(this.#settings);
    this.#map = this.#build();
  }

  get size(): number {
    return this.#map.size;
  }

  get segments(): number {
    return this.#map.segments;
  }

  /** Change à chaque nouveau relief. */
  get version(): number {
    return this.#version;
  }

  /** Hauteur du sol, sur la facette exacte que touche la physique. */
  readonly height = (x: number, z: number): number => this.#map.height(x, z);

  /** Hauteur, pente et nature du sol. */
  sample(x: number, z: number): GroundSample {
    return this.#map.sample(x, z);
  }

  /** Applique des réglages. Retourne `true` si le relief a changé : les objets posés sont à replacer. */
  tune(settings: Partial<TerrainSettings>): boolean {
    const before = this.#settings;
    this.#settings = { ...before, ...settings };
    this.#ground.tune(this.#settings);
    if (RELIEF.every((name) => this.#settings[name] === before[name])) return false;
    this.#clear();
    this.#map = this.#build();
    return true;
  }

  /** @internal */
  dispose(): void {
    this.#clear();
    this.#ground.dispose();
    this.object.removeFromParent();
  }

  #build(): Heightmap {
    const map = new Heightmap(this.#settings, this.#path);
    const geometry = createTerrainGeometry(map);
    geometry.setAttribute('cover', new BufferAttribute(map.cover, 2));
    if (this.#path) {
      const offsets = map.offsets.map((offset) => Math.max(-PATH_LIMIT, Math.min(PATH_LIMIT, offset)));
      geometry.setAttribute('pathOffset', new BufferAttribute(offsets, 1));
    }
    const tiles = Math.min(map.segments, Math.max(1, Math.round(map.size / TILE_METERS)));
    for (const tile of splitTerrain(geometry, tiles)) {
      const mesh = new Mesh(tile, this.#ground.material);
      mesh.receiveShadow = true;
      mesh.castShadow = this.#castShadow;
      this.object.add(mesh);
    }
    const { size, segments, height } = map;
    this.#body = this.#physics?.addTerrain({ size, segments, height, friction: this.#friction }) ?? null;
    this.#version += 1;
    return map;
  }

  #clear(): void {
    for (const mesh of this.object.children) (mesh as Mesh).geometry.dispose();
    this.object.clear();
    if (this.#body) this.#physics?.remove(this.#body);
    this.#body = null;
  }
}
