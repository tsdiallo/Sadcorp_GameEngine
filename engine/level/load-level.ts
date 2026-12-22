import type { GameAsset } from '../assets/build-asset.ts';
import { loadAsset } from '../assets/load-asset.ts';
import { loadHdri } from '../assets/load-hdri.ts';
import type { GameContext } from '../core/engine.ts';
import type { Physics } from '../physics/physics.ts';
import { showProblems } from '../ui/problems.ts';
import { createPath } from '../world/terrain/path.ts';
import type { PlantSpecies } from '../world/vegetation/plants.ts';
import { createSteppePlants } from '../world/vegetation/plants.ts';
import { LevelError, parseLevel, type LevelData } from './format.ts';
import { Level, lightingSettings, terrainSettings, vegetationSettings } from './level.ts';

export interface LoadLevelOptions {
  /** `false` : décor sans collider ni gravité, pour un outil. Sinon la physique est créée si le jeu ne l'a pas fait. */
  readonly physics?: false;
  /** Espèces végétales. Par défaut : celles de la steppe. */
  readonly species?: readonly PlantSpecies[];
  /** Retouche chaque modèle une fois, avant sa première apparition : matières, animations. */
  readonly prepareAsset?: (asset: GameAsset, url: string) => void;
}

/** Lit et valide un `level.json`, sans rien créer. */
export async function readLevel(url: string): Promise<LevelData> {
  const response = await fetch(url);
  // Un serveur de développement répond par la page d'accueil quand un fichier manque.
  if (!response.ok || response.headers.get('Content-Type')?.startsWith('text/html')) {
    throw new LevelError([`fichier introuvable (${url})`], true);
  }
  return parseLevel(await response.text());
}

/** Brouillon passé par le bouton « Tester » de l'éditeur. Absent du build livré aux joueurs. */
const draftUrl = (): string | null => {
  const url = import.meta.env.DEV ? new URLSearchParams(location.search).get('level') : null;
  return url?.startsWith('blob:') ? url : null;
};

/**
 * En développement, prévient à chaque enregistrement valide du fichier. Un fichier invalide est expliqué
 * à l'écran et ignoré. L'événement vient de tools/config-plugin.ts. Retourne le désabonnement.
 */
export function watchLevel(url: string, apply: (level: LevelData) => void): () => void {
  if (!import.meta.hot) return () => {};
  const { pathname } = new URL(url, location.href);
  const receive = (message: { path: string; text: string }) => {
    if (message.path !== pathname) return;
    try {
      const level = parseLevel(message.text);
      showProblems('level.json', []);
      apply(level);
    } catch (error) {
      if (!(error instanceof LevelError)) throw error;
      console.warn(`level.json ignoré : ${error.problems.join(' ; ')}`);
      showProblems('level.json', error.problems);
    }
  };
  const { hot } = import.meta;
  hot.on('engine:level', receive);
  return () => hot.off('engine:level', receive);
}

/** @internal Utiliser `context.loadLevel`. */
export async function loadLevel(
  context: GameContext,
  getPhysics: () => Promise<Physics>,
  source: string | LevelData,
  { physics: wantsPhysics, species, prepareAsset }: LoadLevelOptions,
): Promise<{ level: Level; stop: () => void }> {
  const draft = typeof source === 'string' ? draftUrl() : null;
  const data = typeof source === 'string' ? await readLevel(draft ?? source) : source;
  const base = new URL(typeof source === 'string' ? source : '.', document.baseURI);
  const at = (path: string) => new URL(path, base).href;

  // Avant le terrain, pour qu'il ait un collider.
  const [physics, hdri] = await Promise.all([
    wantsPhysics === false ? null : getPhysics(),
    data.lighting.hdri === undefined ? undefined : loadHdri(at(data.lighting.hdri)),
  ]);
  const path = data.path ? createPath(data.path) : null;
  const atmosphere = context.createAtmosphere(lightingSettings(data), hdri);
  const terrain = context.createTerrain({ settings: terrainSettings(data), ...(path ? { path } : {}) });
  const vegetation = context.createVegetation(terrain, {
    species: species ?? createSteppePlants(),
    settings: vegetationSettings(data),
  });
  const level = await Level.create(data, {
    scene: context.scene,
    physics,
    terrain,
    vegetation,
    atmosphere,
    path,
    loadAsset: async (url, lightmap) => {
      const asset = await loadAsset(at(url), lightmap === undefined ? {} : { lightmap: at(lightmap) });
      prepareAsset?.(asset, url);
      return asset;
    },
  });

  if (typeof source !== 'string' || draft) return { level, stop: () => {} };
  const stop = watchLevel(source, (next) => {
    if (level.needsReload(next)) return location.reload();
    level.apply(next).catch((error: unknown) => showProblems('level.json', [String((error as Error).message)]));
  });
  return { level, stop };
}
