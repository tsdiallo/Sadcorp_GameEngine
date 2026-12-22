import { Euler, Quaternion, Vector3, type Object3D, type Scene, type SkinnedMesh } from 'three/webgpu';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import type { GameAsset } from '../assets/build-asset.ts';
import { createCollider, type Collider } from '../assets/collider.ts';
import type { Physics, PhysicsBody } from '../physics/physics.ts';
import type { Atmosphere, AtmosphereSettings } from '../render/atmosphere.ts';
import type { Path } from '../world/terrain/path.ts';
import type { Terrain, TerrainSettings } from '../world/terrain/terrain.ts';
import type { Vegetation, VegetationSettings } from '../world/vegetation/vegetation.ts';
import type { LevelData, LevelObjectData, LevelTriggerData, Vec3 } from './format.ts';
import { LIGHTING_PRESETS, TERRAIN_PRESETS } from './presets.ts';
import { isInTrigger } from './triggers.ts';

const RADIANS = Math.PI / 180;
const DEFAULT_WIND = 0.5;
const UP = new Vector3(0, 1, 0);

/** Relief complet d'un niveau : préréglage, puis réglages propres au fichier. */
export function terrainSettings({ terrain: { preset, ...own } }: LevelData): TerrainSettings {
  return { ...TERRAIN_PRESETS[preset].settings, ...own };
}

export function lightingSettings({ lighting: { preset, hdri: _, ...own } }: LevelData): AtmosphereSettings {
  return { ...LIGHTING_PRESETS[preset].settings, ...own };
}

export function vegetationSettings(level: LevelData): VegetationSettings {
  const { density, wind = DEFAULT_WIND, zones = [] } = level.vegetation;
  const { seed, grassColor: groundColor } = terrainSettings(level);
  return {
    seed,
    density,
    wind,
    groundColor,
    zones: zones.map(({ position: [x, z], radius, density: share }) => ({ x, z, radius, density: share })),
  };
}

/** Un même modèle peut servir avec et sans lumière précalculée. */
const assetKey = ({ asset, lightmap = '' }: LevelObjectData) => `${asset}|${lightmap}`;

const toQuaternion = ([x, y, z]: Vec3) => new Quaternion().setFromEuler(new Euler(x * RADIANS, y * RADIANS, z * RADIANS));

function scaleCollider(collider: Collider, [x, y, z]: Vec3): Collider {
  const center = { x: collider.center.x * x, y: collider.center.y * y, z: collider.center.z * z };
  if (collider.shape === 'capsule') {
    return { shape: 'capsule', center, radius: collider.radius * Math.max(x, z), height: collider.height * y };
  }
  return { shape: 'box', center, size: { x: collider.size.x * x, y: collider.size.y * y, z: collider.size.z * z } };
}

/** Exemplaire indépendant d'un asset. Un modèle animé a besoin de son propre squelette. */
function instantiate({ object }: GameAsset): Object3D {
  let hasSkeleton = false;
  object.traverse((part) => (hasSkeleton ||= (part as Partial<SkinnedMesh>).isSkinnedMesh === true));
  return hasSkeleton ? cloneSkinned(object) : object.clone(true);
}

/** Objet du niveau, présent dans la scène. */
export interface LevelObject {
  readonly id: string;
  readonly tag: string | undefined;
  readonly data: LevelObjectData;
  readonly object: Object3D;
  /** `null` pour un objet sans collider, ou un niveau chargé sans physique. */
  readonly body: PhysicsBody | null;
}

export interface LevelSpawn {
  readonly position: Vector3;
  readonly rotation: Quaternion;
  /** En radians : 0 = +Z, π/2 = +X. */
  readonly heading: number;
}

export interface TriggerEvent {
  readonly trigger: LevelTriggerData;
  readonly body: PhysicsBody;
  /** `true` à l'entrée, `false` à la sortie. */
  readonly entered: boolean;
}

/** @internal */
export interface LevelParts {
  readonly scene: Scene;
  readonly physics: Physics | null;
  readonly terrain: Terrain;
  readonly vegetation: Vegetation;
  readonly atmosphere: Atmosphere;
  readonly path: Path | null;
  readonly loadAsset: (url: string, lightmap?: string) => Promise<GameAsset>;
}

/** Niveau chargé dans une scène. Tout vient de `data` : le modifier passe par `apply`. */
export class Level {
  readonly terrain: Terrain;
  readonly vegetation: Vegetation;
  readonly atmosphere: Atmosphere;
  readonly physics: Physics | null;
  /** Chemin du niveau, pour y poser un décor ou suivre une course. */
  readonly path: Path | null;
  readonly #scene: Scene;
  readonly #loadAsset: (url: string, lightmap?: string) => Promise<GameAsset>;
  readonly #assets = new Map<string, GameAsset>();
  readonly #tracked = new Map<PhysicsBody, Set<string>>();
  readonly #triggerListeners = new Set<(event: TriggerEvent) => void>();
  readonly #changeListeners = new Set<(change: { readonly relief: boolean }) => void>();
  readonly #center = new Vector3();
  #data: LevelData;
  #objects: readonly LevelObject[] = [];
  #floors: readonly number[] = [];
  #request = 0;
  #disposed = false;

  private constructor(data: LevelData, parts: LevelParts) {
    this.#data = data;
    this.terrain = parts.terrain;
    this.vegetation = parts.vegetation;
    this.atmosphere = parts.atmosphere;
    this.physics = parts.physics;
    this.path = parts.path;
    this.#scene = parts.scene;
    this.#loadAsset = parts.loadAsset;
  }

  /** @internal Utiliser `context.loadLevel`. */
  static async create(data: LevelData, parts: LevelParts): Promise<Level> {
    const level = new Level(data, parts);
    await level.#loadAssets(data);
    level.#place(data, true);
    return level;
  }

  get data(): LevelData {
    return this.#data;
  }

  /** Dans l'ordre du fichier. */
  get objects(): readonly LevelObject[] {
    return this.#objects;
  }

  /** Départ du joueur, posé sur le relief actuel. */
  get spawn(): LevelSpawn {
    const { position: [x, y, z], heading = 0 } = this.#data.spawn;
    const position = new Vector3(x, this.terrain.height(x, z) + y, z);
    return { position, rotation: new Quaternion().setFromAxisAngle(UP, heading * RADIANS), heading: heading * RADIANS };
  }

  tagged(tag: string): LevelObject[] {
    return this.#objects.filter((entry) => entry.tag === tag);
  }

  /** Remet chaque objet à sa place de départ. */
  reset(): void {
    for (const entry of this.#objects) this.#settle(entry.object, entry.body, entry.data);
  }

  /** Suit un corps : ses entrées et sorties de zone sont signalées à `onTrigger`. */
  track(body: PhysicsBody): void {
    if (!this.#tracked.has(body)) this.#tracked.set(body, new Set());
  }

  /** Appelé après chaque pas de simulation où un corps suivi change de zone. Retourne le désabonnement. */
  onTrigger(listener: (event: TriggerEvent) => void): () => void {
    this.#triggerListeners.add(listener);
    return () => this.#triggerListeners.delete(listener);
  }

  /** Appelé après `apply`. `relief` : le sol a changé, replacer ce que le jeu a posé dessus. */
  onChange(listener: (change: { readonly relief: boolean }) => void): () => void {
    this.#changeListeners.add(listener);
    return () => this.#changeListeners.delete(listener);
  }

  /** Le chemin et la photo du ciel sont fixés au chargement : les changer demande de recharger le niveau. */
  needsReload(next: LevelData): boolean {
    const fixed = ({ path, lighting }: LevelData) => JSON.stringify([path ?? null, lighting.hdri ?? null]);
    return fixed(next) !== fixed(this.#data);
  }

  /**
   * Passe à une nouvelle version du niveau sans recharger la scène : seul ce qui a changé est refait.
   * `next` doit sortir de `parseLevel`. Si un appel plus récent le double, celui-ci est abandonné.
   */
  async apply(next: LevelData): Promise<void> {
    if (this.needsReload(next)) throw new Error('Chemin ou photo du ciel modifiés : le niveau est à recharger');
    this.#request += 1;
    const request = this.#request;
    await this.#loadAssets(next);
    if (request !== this.#request || this.#disposed) return;
    const relief = this.terrain.tune(terrainSettings(next));
    this.vegetation.tune(vegetationSettings(next));
    this.atmosphere.tune(lightingSettings(next));
    this.#place(next, relief);
    for (const listener of this.#changeListeners) listener({ relief });
  }

  /** @internal Appelé par le moteur après chaque pas de physique. */
  step(): void {
    const { triggers } = this.#data;
    for (const [body, inside] of this.#tracked) {
      const { x, y, z } = body.collider.center;
      this.#center.set(x, y, z).applyQuaternion(body.rotation).add(body.position);
      triggers.forEach((trigger, i) => {
        const entered = isInTrigger(trigger, this.#floors[i]!, this.#center);
        if (entered === inside.has(trigger.id)) return;
        if (entered) inside.add(trigger.id);
        else inside.delete(trigger.id);
        for (const listener of this.#triggerListeners) listener({ trigger, body, entered });
      });
    }
  }

  /** @internal */
  dispose(): void {
    this.#disposed = true;
    for (const { object } of this.#objects) object.removeFromParent();
    for (const asset of this.#assets.values()) asset.dispose();
    this.#assets.clear();
  }

  async #loadAssets({ objects }: LevelData): Promise<void> {
    const missing = new Map<string, LevelObjectData>();
    for (const entry of objects) if (!this.#assets.has(assetKey(entry))) missing.set(assetKey(entry), entry);
    await Promise.all(
      [...missing].map(async ([key, { asset: url, lightmap }]) => {
        const asset = await this.#loadAsset(url, lightmap);
        // Un autre appel a pu charger le même fichier entre-temps, ou le jeu s'arrêter.
        if (this.#disposed || this.#assets.has(key)) asset.dispose();
        else this.#assets.set(key, asset);
      }),
    );
  }

  /** Accorde les objets et les zones à `next`, en gardant ceux qui n'ont pas changé. */
  #place(next: LevelData, relief: boolean): void {
    this.#data = next;
    const former = new Map(this.#objects.map((entry) => [entry.id, entry]));
    const isSame = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    this.#objects = next.objects.map((data) => {
      const { id, tag } = data;
      const old = former.get(id);
      const build = (entry: LevelObjectData) => [entry.asset, entry.lightmap, entry.collider, entry.mass, old?.body ? entry.scale : null];
      if (!old || !isSame(build(old.data), build(data))) return this.#add(data);
      former.delete(id);
      if (relief || !isSame(old.data, data)) this.#settle(old.object, old.body, data);
      return { id, tag, data, object: old.object, body: old.body };
    });
    for (const { object, body } of former.values()) {
      object.removeFromParent();
      if (body) this.physics?.remove(body);
    }
    this.#floors = next.triggers.map(({ position: [x, y, z] }) => this.terrain.height(x, z) + y);
  }

  #add(data: LevelObjectData): LevelObject {
    const { id, tag, collider: kind = 'auto', mass, scale = [1, 1, 1] } = data;
    const asset = this.#assets.get(assetKey(data))!;
    const turned = data.rotation ?? [0, 0, 0];
    if (asset.lightmap && (turned[0] !== 0 || turned[2] !== 0 || (turned[1] - asset.lightmap.heading) % 360 !== 0)) {
      console.warn(`« ${id} » est tourné de ${turned[1]}°, mais sa lumière est précalculée pour ${asset.lightmap.heading}° : refaire le bake avec --heading.`);
    }
    const object = instantiate(asset);
    object.name = id;
    this.#settle(object, null, data);
    this.#scene.add(object);
    if (!this.physics || kind === 'none') return { id, tag, data, object, body: null };
    const collider = scaleCollider(kind === 'auto' ? asset.collider : createCollider(asset.dimensions, kind), scale);
    const body = this.physics.add({
      type: mass === undefined ? 'fixed' : 'dynamic',
      object,
      collider,
      ...(mass === undefined ? {} : { mass }),
    });
    return { id, tag, data, object, body };
  }

  #settle(object: Object3D, body: PhysicsBody | null, { position: [x, y, z], rotation = [0, 0, 0], scale = [1, 1, 1] }: LevelObjectData): void {
    object.position.set(x, this.terrain.height(x, z) + y, z);
    object.quaternion.copy(toQuaternion(rotation));
    object.scale.set(...scale);
    body?.teleport(object.position, object.quaternion);
  }
}
