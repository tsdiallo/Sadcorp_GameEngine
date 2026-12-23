import { Ajv2020 } from 'ajv/dist/2020.js';
import { readdirSync, readFileSync } from 'node:fs';
import { Group, Mesh, MeshStandardMaterial, BoxGeometry, Scene } from 'three/webgpu';
import { afterEach, describe, expect, it } from 'vitest';
import { LevelHistory } from '../editor/history.ts';
import {
  addObject, addTrigger, addZone, besideSpawn, duplicateItem, freeId, listItems, movePlacement, placementOf, removeItem, updateObject,
} from '../editor/items.ts';
import type { GameAsset } from '../engine/assets/build-asset.ts';
import { createCollider } from '../engine/assets/collider.ts';
import { QUALITY_PRESETS } from '../engine/gpu/quality.ts';
import { EMPTY_LEVEL, formatLevel, LevelError, parseLevel, type LevelData, type LevelTriggerData } from '../engine/level/format.ts';
import { Level, terrainSettings, vegetationSettings } from '../engine/level/level.ts';
import { LIGHTING_PRESETS, TERRAIN_PRESETS } from '../engine/level/presets.ts';
import { isInTrigger } from '../engine/level/triggers.ts';
import { RapierPhysics } from '../engine/physics/physics.ts';
import type { Atmosphere } from '../engine/render/atmosphere.ts';
import { createPath } from '../engine/world/terrain/path.ts';
import { Terrain } from '../engine/world/terrain/terrain.ts';
import { createSteppePlants } from '../engine/world/vegetation/plants.ts';
import { Vegetation } from '../engine/world/vegetation/vegetation.ts';

const schema = JSON.parse(readFileSync('engine/level/level.schema.json', 'utf8'));
const ajv = new Ajv2020({ allErrors: true, strict: false }).compile(schema);
const demoText = readFileSync('games/sandbox-demo/public/level.json', 'utf8');
const demo = parseLevel(demoText);

const problems = (raw: unknown): readonly string[] => {
  try {
    parseLevel(raw as string);
    return [];
  } catch (error) {
    expect(error).toBeInstanceOf(LevelError);
    return (error as LevelError).problems;
  }
};
/** Copie du niveau de la démo, une valeur changée. */
const withValue = (path: string, value: unknown): unknown => {
  const copy = JSON.parse(demoText);
  const keys = path.split('.');
  const last = keys.pop()!;
  const parent = keys.reduce((node, key) => node[key], copy);
  if (value === undefined) delete parent[last];
  else parent[last] = value;
  return copy;
};

describe('format level.json', () => {
  it.each(readdirSync('games'))('le niveau de %s est valide et déjà mis en forme', (game) => {
    const text = readFileSync(`games/${game}/public/level.json`, 'utf8');
    expect(formatLevel(parseLevel(text))).toBe(text);
  });

  it('le niveau vide est valide', () => {
    expect(parseLevel(formatLevel(EMPTY_LEVEL))).toEqual(EMPTY_LEVEL);
  });

  it('signale tous les problèmes, avec leur chemin', () => {
    const raw = withValue('objects.2.position.1', 'haut') as Record<string, unknown>;
    raw.seed = 3;
    delete raw.spawn;
    const found = problems(raw);
    expect(found).toHaveLength(3);
    expect(found.join('\n')).toMatch(/objects\[2\]\.position\[1\]/);
    expect(found.join('\n')).toMatch(/seed : réglage inconnu/);
    expect(found.join('\n')).toMatch(/spawn : réglage manquant/);
  });

  it('explique un JSON illisible', () => {
    expect(problems('{ "version": ')[0]).toMatch(/JSON illisible/);
  });

  it.each([
    ['version', 2],
    ['name', ''],
    ['terrain.preset', 'lune'],
    ['terrain.seed', 1.5],
    ['terrain.amplitude', 'haute'],
    ['terrain.inconnu', 1],
    ['lighting.sunColor', 'orange'],
    ['lighting.hdri', '../secret.hdr'],
    ['vegetation.density', 3],
    ['vegetation.zones', [{ id: 'a', position: [0, 0], radius: 0, density: 1 }]],
    ['path.points', [[0, 0]]],
    ['objects.0.id', 'Caisse 1'],
    ['objects.0.asset', 'https://ailleurs.test/x.glb'],
    ['objects.0.position', [0, 0]],
    ['objects.0.position', [0, 0, 9999]],
    ['objects.0.scale', [1, 0, 1]],
    ['objects.0.collider', 'sphere'],
    ['objects.0.mass', -1],
    ['triggers.0.shape', 'cone'],
    ['triggers.0.size', undefined],
    ['spawn', undefined],
    ['objects', {}],
  ])('refuse %s = %j, comme un validateur du commerce', (path, value) => {
    const raw = withValue(path, value);
    expect(ajv(raw)).toBe(false);
    expect(problems(raw).length).toBeGreaterThan(0);
  });

  it('accepte ce que le validateur du commerce accepte', () => {
    for (const raw of [JSON.parse(demoText), withValue('path', undefined), withValue('objects', []), withValue('terrain.amplitude', 12), withValue('objects.0.scale', [2, 1, 0.5])]) {
      expect(ajv(raw)).toBe(true);
      expect(problems(raw)).toEqual([]);
    }
  });

  it('refuse deux identifiants égaux, une boucle de deux points et une masse sans collider', () => {
    expect(problems(withValue('objects.1.id', 'caisse-1')).join()).toMatch(/caisse-1/);
    expect(problems(withValue('path.points', [[0, 0], [10, 0]])).length).toBe(1);
    expect(problems(withValue('objects.0.collider', 'none')).length).toBe(1);
  });

  it('chaque préréglage du schéma existe, et inversement', () => {
    const { terrain, lighting } = schema.properties;
    expect(Object.keys(TERRAIN_PRESETS).sort()).toEqual([...terrain.properties.preset.enum].sort());
    expect(Object.keys(LIGHTING_PRESETS).sort()).toEqual([...lighting.properties.preset.enum].sort());
  });

  it('un réglage du niveau passe devant son préréglage', () => {
    const level = parseLevel(withValue('terrain.amplitude', 3) as string);
    expect(terrainSettings(level)).toEqual({ ...TERRAIN_PRESETS.steppe.settings, seed: 7, amplitude: 3 });
  });
});

describe('zones de déclenchement', () => {
  const zone: LevelTriggerData = { id: 'z', shape: 'box', position: [10, 1, 20], heading: 90, size: [2, 3, 8] };
  it('tournent avec leur direction', () => {
    // À 90°, la longueur (8 m) est le long de X.
    expect(isInTrigger(zone, 5, { x: 13.9, y: 6, z: 20 })).toBe(true);
    expect(isInTrigger(zone, 5, { x: 10, y: 6, z: 21.5 })).toBe(false);
  });
  it('sont limitées en hauteur', () => {
    expect(isInTrigger(zone, 5, { x: 10, y: 4.9, z: 20 })).toBe(false);
    expect(isInTrigger(zone, 5, { x: 10, y: 8.1, z: 20 })).toBe(false);
  });
  it("un cylindre n'a pas les coins de la boîte", () => {
    const corner = { x: 13.8, y: 6, z: 20.9 };
    expect(isInTrigger(zone, 5, corner)).toBe(true);
    expect(isInTrigger({ ...zone, shape: 'cylinder' }, 5, corner)).toBe(false);
  });
});

describe('chemin', () => {
  const path = createPath(demo.path!);
  it('mesure le côté et la distance', () => {
    for (let i = 0; i < 200; i += 1) {
      for (const side of [-3, 0, 2]) {
        const { x, z } = path.point(i / 200, side);
        expect(path.offset(x, z)).toBeCloseTo(side, 0);
      }
    }
  });
  it('ouvert, il garde ses deux bouts', () => {
    const open = createPath({ points: [[0, 0], [0, 50]], halfWidth: 2, closed: false });
    expect(open.point(0).z).toBeCloseTo(0);
    expect(open.point(1).z).toBeCloseTo(50);
    expect(Math.abs(open.offset(0, 60))).toBeCloseTo(10, 1);
  });
});

const levels: { level: Level; physics: RapierPhysics; dispose: () => void }[] = [];
afterEach(() => levels.splice(0).forEach(({ dispose }) => dispose()));

const SIZE = { x: 1, y: 1, z: 1 };

/** Niveau réel, avec relief et physique ; seuls le modèle et la lumière sont remplacés. */
async function build(data: LevelData) {
  const scene = new Scene();
  const physics = await RapierPhysics.create({ gravity: -10 });
  const path = data.path ? createPath(data.path) : null;
  const terrain = new Terrain(physics, QUALITY_PRESETS.low, { settings: terrainSettings(data), ...(path && { path }) });
  const vegetation = new Vegetation(terrain, QUALITY_PRESETS.low, { species: createSteppePlants(), settings: vegetationSettings(data) }, () => null);
  const loaded: string[] = [];
  const level = await Level.create(data, {
    scene, physics, terrain, vegetation, path,
    atmosphere: { tune: () => {} } as unknown as Atmosphere,
    loadAsset: async (url) => {
      loaded.push(url);
      const object = new Group().add(new Mesh(new BoxGeometry(1, 1, 1).translate(0, 0.5, 0), new MeshStandardMaterial()));
      return {
        object, dimensions: SIZE, animations: [], dispose: () => {}, collider: createCollider(SIZE, 'box'),
      } as unknown as GameAsset;
    },
  });
  const built = { level, physics, loaded, scene, dispose: () => (level.dispose(), physics.dispose()) };
  levels.push(built);
  return built;
}

describe('niveau chargé', () => {
  it('pose chaque objet à sa hauteur au-dessus du sol, un modèle chargé une fois', async () => {
    const { level, loaded } = await build(demo);
    expect(loaded).toEqual(['./assets/crate.glb']);
    expect(level.tagged('caisse')).toHaveLength(5);
    for (const { data: { position: [x, y, z] }, object, body } of level.objects) {
      expect(object.position.y).toBeCloseTo(level.terrain.height(x, z) + y, 6);
      expect(body).not.toBeNull();
    }
  });

  it('ne touche que ce qui change', async () => {
    const { level } = await build(demo);
    const before = level.objects.map(({ body }) => body);
    const version = level.terrain.version;
    await level.apply(movePlacement(demo, { kind: 'object', id: 'caisse-2' }, { position: [10, 2, 5], rotation: [0, 90, 0], scale: [1, 1, 1] }));
    expect(level.objects.map(({ body }) => body)).toEqual(before);
    expect(level.objects[1]!.object.position.y).toBeCloseTo(level.terrain.height(10, 5) + 2, 6);
    expect(level.terrain.version).toBe(version);
  });

  it('ne pose pas un objet sur le départ', () => {
    const level = { ...demo, spawn: { position: [46, 0, -30] as const, heading: 90 } };
    expect(besideSpawn(level, 60, -30)).toEqual({ x: 60, z: -30 });
    const { x, z } = besideSpawn(level, 46, -30);
    expect([x, z].map((value) => Math.round(value))).toEqual([46, -35]);
  });

  it('ajoute, enlève et retaille les objets avec leur corps physique', async () => {
    const { level, physics } = await build(demo);
    const [added] = addObject(demo, './assets/crate.glb', 0, 0);
    await level.apply(updateObject(added, 'crate-1', { scale: [2, 2, 2] }));
    const crate = level.objects.at(-1)!;
    expect(crate.body!.collider).toMatchObject({ shape: 'box', size: { x: 2, y: 2, z: 2 } });
    // Un peu à côté de la grille du relief : Rapier laisse passer un rayon exactement sur une arête.
    const highest = () => {
      physics.step();
      return 100 - physics.raycast({ x: 0.13, y: 100, z: 0.17 }, { x: 0, y: -1, z: 0 }, 200)!.distance;
    };
    expect(highest()).toBeCloseTo(crate.object.position.y + 2, 1);
    await level.apply(removeItem(level.data, { kind: 'object', id: 'crate-1' }));
    expect(highest()).toBeCloseTo(level.terrain.height(0.13, 0.17), 2);
    expect(level.objects).toHaveLength(5);
  });

  it('suit un corps dans les zones : une entrée, une sortie', async () => {
    const { level } = await build(demo);
    const { body } = level.objects[0]!;
    const events: string[] = [];
    level.track(body!);
    level.onTrigger(({ trigger, entered }) => events.push(`${trigger.id} ${entered}`));
    for (const z of [-30, -15, -15, 0]) {
      body!.teleport({ x: 46, y: level.terrain.height(46, z) + 1, z });
      level.step();
    }
    expect(events).toEqual(['arrivee true', 'arrivee false']);
  });

  it('demande un rechargement si le chemin ou le ciel changent, pas pour le reste', async () => {
    const { level } = await build(demo);
    const { path: _path, ...withoutPath } = demo;
    expect(level.needsReload(withoutPath)).toBe(true);
    expect(level.needsReload({ ...demo, lighting: { preset: 'midi' } })).toBe(true);
    expect(level.needsReload({ ...demo, terrain: { preset: 'canyon', seed: 1 } })).toBe(false);
  });
});

describe("modifications de l'éditeur", () => {
  it('chacune donne un niveau valide', () => {
    let level = demo;
    for (const add of [(l: LevelData) => addObject(l, './assets/Vieille Caisse.glb', 1.23456, 2), (l: LevelData) => addTrigger(l, 5, 5), (l: LevelData) => addZone(l, 9, 9)]) {
      const [next, item] = add(level);
      level = duplicateItem(next, item)![0];
      level = movePlacement(level, item, { position: [900, 0.12345, 3], rotation: [0, 725.123, -190], scale: [-3, 400, 0.0001].map(Math.abs) as never });
      expect(problems(formatLevel(level))).toEqual([]);
    }
    expect(level.objects.at(-1)!.id).toBe('vieille-caisse-2');
    expect(level.objects.at(-2)!.rotation).toEqual([0, 5.12, 170]);
    for (const item of listItems(level)) level = removeItem(level, item);
    expect(listItems(level)).toEqual([{ kind: 'spawn', id: 'depart' }]);
    expect(problems(formatLevel(level))).toEqual([]);
  });

  it('reposer un élément à sa place ne change rien au fichier', () => {
    for (const item of listItems(demo)) {
      expect(formatLevel(movePlacement(demo, item, placementOf(demo, item)!))).toBe(demoText);
    }
  });

  it('un objet visuel perd sa masse', () => {
    expect(updateObject(demo, 'caisse-1', { collider: 'none' }).objects[0]).not.toHaveProperty('mass');
  });

  it('un identifiant libre est toujours trouvé', () => {
    expect(freeId([{ id: 'été-1' }, { id: 'ete-1' }], './Été.glb')).toBe('ete-2');
    expect(freeId([], '///')).toBe('objet-1');
  });

  it('annule et rétablit, sans enregistrer un geste en cours', () => {
    const history = new LevelHistory(demo);
    const [a] = addZone(demo, 0, 0);
    history.preview(a);
    expect(history.isDirty).toBe(false);
    history.commit(a);
    history.commit(a);
    expect(history.isDirty).toBe(true);
    history.undo();
    expect(history.current).toBe(demo);
    expect([history.canUndo, history.canRedo, history.isDirty]).toEqual([false, true, false]);
    history.redo();
    expect(history.current).toBe(a);
    history.markSaved();
    expect(history.isDirty).toBe(false);
  });
});
