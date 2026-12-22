import type { AtmosphereSettings } from '../render/atmosphere.ts';
import type { TerrainSettings } from '../world/terrain/terrain.ts';
import { findProblems, type JsonSchema } from './json-schema.ts';
import schema from './level.schema.json';
import type { LightingPreset, TerrainPreset } from './presets.ts';

/** Version du format écrite dans chaque fichier. À augmenter à chaque changement incompatible. */
export const LEVEL_VERSION = 1;

export type Vec2 = readonly [x: number, z: number];
export type Vec3 = readonly [x: number, y: number, z: number];

/** Modèle `.glb` posé dans le niveau. `position[1]` est une hauteur au-dessus du sol. */
export interface LevelObjectData {
  readonly id: string;
  readonly asset: string;
  /** Lumière précalculée du décor. Absente ou illisible, il garde l'éclairage dynamique. */
  readonly lightmap?: string;
  readonly tag?: string;
  readonly position: Vec3;
  /** En degrés. */
  readonly rotation?: Vec3;
  readonly scale?: Vec3;
  readonly collider?: 'auto' | 'box' | 'capsule' | 'none';
  /** En kg. Présente : objet mobile ; absente : décor fixe. */
  readonly mass?: number;
}

export interface LevelTriggerData {
  readonly id: string;
  readonly tag?: string;
  readonly shape: 'box' | 'cylinder';
  /** Centre de la base, hauteur comptée depuis le sol. */
  readonly position: Vec3;
  /** En degrés, autour de la verticale. */
  readonly heading?: number;
  readonly size: Vec3;
}

export interface VegetationZoneData {
  readonly id: string;
  readonly position: Vec2;
  readonly radius: number;
  /** 0 = clairière, 1 = pleine densité, 3 = fourré. */
  readonly density: number;
}

export interface LevelPathData {
  readonly points: readonly Vec2[];
  readonly halfWidth: number;
  readonly closed: boolean;
}

/** Contenu d'un `level.json`. Référence complète : `level.schema.json`. */
export interface LevelData {
  readonly $schema?: string;
  readonly version: typeof LEVEL_VERSION;
  readonly name: string;
  readonly terrain: Partial<Omit<TerrainSettings, 'seed'>> & { readonly preset: TerrainPreset; readonly seed: number };
  readonly path?: LevelPathData;
  readonly vegetation: { readonly density: number; readonly wind?: number; readonly zones?: readonly VegetationZoneData[] };
  readonly lighting: Partial<AtmosphereSettings> & { readonly preset: LightingPreset; readonly hdri?: string };
  readonly spawn: { readonly position: Vec3; readonly heading?: number };
  readonly objects: readonly LevelObjectData[];
  readonly triggers: readonly LevelTriggerData[];
}

export class LevelError extends Error {
  readonly problems: readonly string[];
  /** Le fichier n'existe pas, au lieu d'être invalide. */
  readonly isMissing: boolean;

  constructor(problems: readonly string[], isMissing = false) {
    super(`level.json : ${problems.join(' ; ')}`);
    this.name = 'LevelError';
    this.problems = problems;
    this.isMissing = isMissing;
  }
}

/** Vérifie un niveau (texte JSON ou objet) contre le schéma. Signale tous les problèmes d'un coup. */
export function parseLevel(source: unknown): LevelData {
  let raw = source;
  if (typeof source === 'string') {
    try {
      raw = JSON.parse(source);
    } catch (error) {
      throw new LevelError([`JSON illisible : ${(error as Error).message}`]);
    }
  }
  const problems = findProblems(schema as JsonSchema, raw);
  if (problems.length === 0) problems.push(...findConflicts(raw as LevelData));
  if (problems.length) throw new LevelError(problems);
  return raw as LevelData;
}

/** Règles qu'un schéma JSON ne sait pas exprimer simplement. Annoncées dans sa description. */
function findConflicts({ objects, triggers, vegetation, path }: LevelData): string[] {
  const problems: string[] = [];
  for (const [name, list] of Object.entries({ objects, triggers, 'vegetation.zones': vegetation.zones ?? [] })) {
    const seen = new Set<string>();
    list.forEach(({ id }, i) => {
      if (seen.has(id)) problems.push(`${name}[${i}].id : « ${id} » est déjà pris`);
      seen.add(id);
    });
  }
  objects.forEach(({ mass, collider, lightmap }, i) => {
    if (mass !== undefined && lightmap !== undefined) problems.push(`objects[${i}].lightmap : la lumière précalculée ne convient qu'à un décor fixe, sans mass`);
    if (mass !== undefined && collider === 'none') problems.push(`objects[${i}].mass : un objet mobile a besoin d'un collider`);
  });
  if (path?.closed && path.points.length < 3) problems.push('path.points : un chemin fermé a au moins 3 points');
  return problems;
}

const LINE_WIDTH = 160;

/** Texte d'un niveau, lisible et stable : un objet par ligne quand il y tient, le même texte à chaque export. */
export function formatLevel(level: LevelData): string {
  const inline = (value: unknown): string => {
    if (Array.isArray(value)) return `[${value.map(inline).join(', ')}]`;
    if (typeof value !== 'object' || value === null) return JSON.stringify(value);
    const entries = Object.entries(value).map(([key, child]) => `${JSON.stringify(key)}: ${inline(child)}`);
    return entries.length ? `{ ${entries.join(', ')} }` : '{}';
  };
  const write = (value: unknown, indent: string, isRoot = false): string => {
    const line = inline(value);
    if (typeof value !== 'object' || value === null || (!isRoot && indent.length + line.length <= LINE_WIDTH)) return line;
    const inner = `${indent}  `;
    if (Array.isArray(value)) {
      const lines: string[] = [];
      for (const child of value) {
        const text = write(child, inner);
        const last = lines.at(-1);
        // Une liste de points remplit la ligne ; partout ailleurs, un élément par ligne.
        if (Array.isArray(child) && last && inner.length + last.length + text.length + 2 <= LINE_WIDTH) {
          lines[lines.length - 1] = `${last}, ${text}`;
        } else lines.push(text);
      }
      return `[\n${lines.map((text) => inner + text).join(',\n')}\n${indent}]`;
    }
    const entries = Object.entries(value).map(([key, child]) => `${inner}${JSON.stringify(key)}: ${write(child, inner)}`);
    return `{\n${entries.join(',\n')}\n${indent}}`;
  };
  // `undefined` n'existe pas en JSON : une clé effacée par un outil ne doit pas ressortir.
  return `${write(JSON.parse(JSON.stringify(level)), '', true)}\n`;
}

/** Niveau vide mais valide, pour commencer. */
export const EMPTY_LEVEL: LevelData = {
  version: LEVEL_VERSION,
  name: 'Nouveau niveau',
  terrain: { preset: 'steppe', seed: 1 },
  vegetation: { density: 0.8 },
  lighting: { preset: 'midi' },
  spawn: { position: [0, 0, 0] },
  objects: [],
  triggers: [],
};
