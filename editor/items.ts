import type { LevelData, LevelObjectData, LevelTriggerData, Vec3, VegetationZoneData } from '@engine';

/** Ce qui se sélectionne et se déplace dans l'éditeur. */
export type ItemKind = 'object' | 'trigger' | 'zone' | 'spawn';

export interface ItemRef {
  readonly kind: ItemKind;
  readonly id: string;
}

/** Place d'un élément. `position[1]` est une hauteur au-dessus du sol, `rotation` est en degrés. */
export interface Placement {
  readonly position: Vec3;
  readonly rotation: Vec3;
  readonly scale: Vec3;
}

export const SPAWN: ItemRef = { kind: 'spawn', id: 'depart' };

const LIMIT = 500; // m, comme dans level.schema.json
const round = (value: number, decimals: number) => Number(value.toFixed(decimals)) + 0; // « + 0 » efface le signe de -0
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const meters = (value: number) => clamp(round(value, 3), -LIMIT, LIMIT);
/** Ramené entre -180 et 180. */
const degrees = (value: number) => round(value - 360 * Math.round(value / 360), 2);
const triple = (values: Vec3, map: (value: number) => number): Vec3 => [map(values[0]), map(values[1]), map(values[2])];

export const isSameItem = (a: ItemRef | null, b: ItemRef | null) => a?.kind === b?.kind && a?.id === b?.id;

export function listItems({ objects, triggers, vegetation }: LevelData): ItemRef[] {
  return [
    SPAWN,
    ...objects.map(({ id }): ItemRef => ({ kind: 'object', id })),
    ...triggers.map(({ id }): ItemRef => ({ kind: 'trigger', id })),
    ...(vegetation.zones ?? []).map(({ id }): ItemRef => ({ kind: 'zone', id })),
  ];
}

export const findObject = (level: LevelData, id: string) => level.objects.find((entry) => entry.id === id);
export const findTrigger = (level: LevelData, id: string) => level.triggers.find((entry) => entry.id === id);
export const findZone = (level: LevelData, id: string) => level.vegetation.zones?.find((entry) => entry.id === id);

/** Place actuelle d'un élément, ou `null` s'il n'existe plus. */
export function placementOf(level: LevelData, { kind, id }: ItemRef): Placement | null {
  if (kind === 'spawn') {
    const { position, heading = 0 } = level.spawn;
    return { position, rotation: [0, heading, 0], scale: [1, 1, 1] };
  }
  if (kind === 'object') {
    const entry = findObject(level, id);
    return entry ? { position: entry.position, rotation: entry.rotation ?? [0, 0, 0], scale: entry.scale ?? [1, 1, 1] } : null;
  }
  if (kind === 'trigger') {
    const entry = findTrigger(level, id);
    return entry ? { position: entry.position, rotation: [0, entry.heading ?? 0, 0], scale: entry.size } : null;
  }
  const zone = findZone(level, id);
  return zone ? { position: [zone.position[0], 0, zone.position[1]], rotation: [0, 0, 0], scale: [zone.radius, 1, zone.radius] } : null;
}

const replace = <T extends { readonly id: string }>(list: readonly T[], id: string, change: (entry: T) => T): T[] =>
  list.map((entry) => (entry.id === id ? change(entry) : entry));

/** Objet sans ses réglages par défaut, clés toujours dans le même ordre : le fichier ne garde que ce qui compte. */
function tidyObject({ id, asset, lightmap, tag, position, rotation, scale, collider, mass }: LevelObjectData): LevelObjectData {
  return {
    id,
    asset,
    // Un objet rendu mobile perd sa lumière précalculée : elle ne le suivrait pas.
    ...(lightmap && (mass === undefined || collider === 'none') ? { lightmap } : {}),
    ...(tag ? { tag } : {}),
    position,
    ...(rotation?.some((value) => value !== 0) ? { rotation } : {}),
    ...(scale?.some((value) => value !== 1) ? { scale } : {}),
    ...(collider && collider !== 'auto' ? { collider } : {}),
    ...(mass === undefined || collider === 'none' ? {} : { mass }),
  };
}

export function updateObject(level: LevelData, id: string, change: Partial<Record<keyof LevelObjectData, unknown>>): LevelData {
  return { ...level, objects: replace(level.objects, id, (entry) => tidyObject({ ...entry, ...change } as LevelObjectData)) };
}

export function updateTrigger(level: LevelData, id: string, change: Partial<Record<keyof LevelTriggerData, unknown>>): LevelData {
  const triggers = replace(level.triggers, id, (entry) => {
    const { id: name, tag, shape, position, heading, size } = { ...entry, ...change } as LevelTriggerData;
    return { id: name, ...(tag ? { tag } : {}), shape, position, ...(heading ? { heading } : {}), size };
  });
  return { ...level, triggers };
}

export function updateZone(level: LevelData, id: string, change: Partial<VegetationZoneData>): LevelData {
  const zones = replace(level.vegetation.zones ?? [], id, (entry) => ({ ...entry, ...change }));
  return { ...level, vegetation: { ...level.vegetation, zones } };
}

/** Déplace un élément. Les valeurs sont arrondies au millimètre et au centième de degré : le fichier reste lisible. */
export function movePlacement(level: LevelData, item: ItemRef, placement: Placement): LevelData {
  const position = triple(placement.position, meters);
  const rotation = triple(placement.rotation, degrees);
  if (item.kind === 'spawn') return { ...level, spawn: { position, heading: rotation[1] } };
  if (item.kind === 'object') {
    return updateObject(level, item.id, { position, rotation, scale: triple(placement.scale, (value) => clamp(round(value, 3), 0.01, 100)) });
  }
  if (item.kind === 'trigger') {
    const size = triple(placement.scale, (value) => clamp(round(value, 2), 0.1, 1000));
    return updateTrigger(level, item.id, { position, heading: rotation[1], size });
  }
  const former = findZone(level, item.id)?.radius ?? 1;
  const [across, , along] = placement.scale;
  // Un cercle n'a qu'un rayon : on retient l'axe que la poignée a étiré.
  const radius = clamp(round(Math.abs(across - former) > Math.abs(along - former) ? across : along, 1), 1, 300);
  return updateZone(level, item.id, { position: [position[0], position[2]], radius });
}

/** « ./assets/Vieille Caisse.glb » → « vieille-caisse-1 », ou le premier numéro libre. */
export function freeId(taken: readonly { readonly id: string }[], name: string): string {
  const base =
    name
      .replace(/^.*\//, '')
      .replace(/\.glb$/i, '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'objet';
  const used = new Set(taken.map(({ id }) => id));
  for (let i = 1; ; i += 1) if (!used.has(`${base}-${i}`)) return `${base}-${i}`;
}

type Added = readonly [level: LevelData, item: ItemRef];

/** L'éditeur s'ouvre centré sur le départ : un objet posé là se retrouverait dans la voiture. Il est mis à côté. */
export function besideSpawn({ spawn }: LevelData, x: number, z: number, distance = 5): { x: number; z: number } {
  const [spawnX, , spawnZ] = spawn.position;
  if (Math.hypot(x - spawnX, z - spawnZ) >= distance) return { x, z };
  const angle = ((spawn.heading ?? 0) * Math.PI) / 180;
  return { x: spawnX + Math.cos(angle) * distance, z: spawnZ - Math.sin(angle) * distance };
}

export function addObject(level: LevelData, asset: string, x: number, z: number): Added {
  const id = freeId(level.objects, asset);
  const objects = [...level.objects, { id, asset, position: [meters(x), 0, meters(z)] as const }];
  return [{ ...level, objects }, { kind: 'object', id }];
}

export function addTrigger(level: LevelData, x: number, z: number): Added {
  const id = freeId(level.triggers, 'zone');
  const triggers = [...level.triggers, { id, shape: 'box', position: [meters(x), 0, meters(z)], size: [6, 3, 6] } as const];
  return [{ ...level, triggers }, { kind: 'trigger', id }];
}

export function addZone(level: LevelData, x: number, z: number): Added {
  const zones = level.vegetation.zones ?? [];
  const id = freeId(zones, 'plantes');
  const zone = { id, position: [meters(x), meters(z)], radius: 15, density: 0 } as const;
  return [{ ...level, vegetation: { ...level.vegetation, zones: [...zones, zone] } }, { kind: 'zone', id }];
}

export function removeItem(level: LevelData, { kind, id }: ItemRef): LevelData {
  const others = <T extends { readonly id: string }>(list: readonly T[]) => list.filter((entry) => entry.id !== id);
  if (kind === 'object') return { ...level, objects: others(level.objects) };
  if (kind === 'trigger') return { ...level, triggers: others(level.triggers) };
  if (kind === 'zone') {
    const { zones = [], ...vegetation } = level.vegetation;
    const left = others(zones);
    return { ...level, vegetation: left.length ? { ...vegetation, zones: left } : vegetation };
  }
  return level;
}

/** Copie posée un peu à côté de l'original. */
export function duplicateItem(level: LevelData, item: ItemRef): Added | null {
  const base = item.id.replace(/-\d+$/, '');
  const [object, trigger, zone] = [findObject(level, item.id), findTrigger(level, item.id), findZone(level, item.id)];
  if (item.kind === 'object' && object) {
    const id = freeId(level.objects, base);
    const [x, y, z] = object.position;
    return [{ ...level, objects: [...level.objects, { ...object, id, position: [meters(x + 1.5), y, z] }] }, { kind: 'object', id }];
  }
  if (item.kind === 'trigger' && trigger) {
    const id = freeId(level.triggers, base);
    const [x, y, z] = trigger.position;
    const position = [meters(x + trigger.size[0]), y, z] as const;
    return [{ ...level, triggers: [...level.triggers, { ...trigger, id, position }] }, { kind: 'trigger', id }];
  }
  if (item.kind === 'zone' && zone) {
    const zones = level.vegetation.zones ?? [];
    const id = freeId(zones, base);
    const position = [meters(zone.position[0] + zone.radius), zone.position[1]] as const;
    return [{ ...level, vegetation: { ...level.vegetation, zones: [...zones, { ...zone, id, position }] } }, { kind: 'zone', id }];
  }
  return null;
}
