import { readFileSync } from 'node:fs';
import { Matrix4, PerspectiveCamera, Vector3, type InstancedMesh, type Mesh } from 'three/webgpu';
import { afterEach, describe, expect, it } from 'vitest';
import { QUALITY_PRESETS, type QualityTier } from '../engine/gpu/quality.ts';
import { parseLevel } from '../engine/level/format.ts';
import { RapierPhysics } from '../engine/physics/physics.ts';
import { createNoise } from '../engine/world/random.ts';
import { Heightmap, type TerrainPath } from '../engine/world/terrain/heightmap.ts';
import { createPath } from '../engine/world/terrain/path.ts';
import { Terrain, TERRAIN_DEFAULTS } from '../engine/world/terrain/terrain.ts';
import { growCell, type CellRequest } from '../engine/world/vegetation/placement.ts';
import { createSteppePlants } from '../engine/world/vegetation/plants.ts';
import { Vegetation, type VegetationSettings } from '../engine/world/vegetation/vegetation.ts';

const worlds: RapierPhysics[] = [];
afterEach(() => worlds.splice(0).forEach((world) => world.dispose()));

/** Circuit de la démo. */
const TRACK = createPath(parseLevel(readFileSync('games/sandbox-demo/public/level.json', 'utf8')).path!);
const SETTINGS = { ...TERRAIN_DEFAULTS, seed: 7 };
/** Piste rectiligne le long de l'axe Z. */
const PATH: TerrainPath = { offset: (x) => x, halfWidth: 3.6 };
const DOWN = { x: 0, y: -1, z: 0 };

async function createWorld(settings = SETTINGS, path?: TerrainPath) {
  const physics = await RapierPhysics.create({ gravity: -14 });
  worlds.push(physics);
  return { physics, terrain: new Terrain(physics, QUALITY_PRESETS.low, { settings, ...(path && { path }) }) };
}

/** Jamais pile sur une arête : Rapier laisse passer un rayon vertical exactement aligné sur la grille. */
const spots = Array.from({ length: 200 }, (_, i) => [((i * 37.713) % 400) - 200.017, ((i * 91.357) % 400) - 200.023] as const);

describe('relief', () => {
  it('dépend de la graine et de rien d’autre', () => {
    const first = new Heightmap(SETTINGS, PATH);
    expect(new Heightmap(SETTINGS, PATH).heights).toEqual(first.heights);
    expect(new Heightmap({ ...SETTINGS, seed: 8 }, PATH).heights).not.toEqual(first.heights);
  });

  it('donne un bruit entre 0 et 1, différent selon la graine', () => {
    const [a, b] = [createNoise(1), createNoise(2)];
    const values = spots.map(([x, z]) => a(x / 9, z / 9));
    expect(Math.min(...values)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...values)).toBeLessThanOrEqual(1);
    expect(spots.filter(([x, z], i) => Math.abs(b(x / 9, z / 9) - values[i]!) > 0.05).length).toBeGreaterThan(100);
  });

  it.each([10, 25, 40])('ne dépasse jamais %i° entre deux points voisins', (maxSlope) => {
    const map = new Heightmap({ ...SETTINGS, amplitude: 40, scale: 30, maxSlope });
    const side = map.segments + 1;
    const cell = map.size / map.segments;
    let steepest = 0;
    for (let i = 0; i < map.heights.length; i += 1) {
      if (i % side < map.segments) steepest = Math.max(steepest, Math.abs(map.heights[i + 1]! - map.heights[i]!));
      if (i + side < map.heights.length) steepest = Math.max(steepest, Math.abs(map.heights[i + side]! - map.heights[i]!));
    }
    const degrees = (Math.atan(steepest / cell) * 180) / Math.PI;
    expect(degrees).toBeLessThanOrEqual(maxSlope + 0.01);
    expect(degrees).toBeGreaterThan(maxSlope * 0.8); // Le réglage sert vraiment.
  });

  it.each([1, 7, 42, 99_999])('garde la piste praticable avec la graine %i', (seed) => {
    const map = new Heightmap({ ...SETTINGS, seed, amplitude: 25 }, PATH);
    for (let z = -105; z <= 105; z += 3) {
      const { slope, earth, rock } = map.sample(0, z);
      expect(slope).toBeLessThan(6);
      expect(earth).toBeGreaterThan(0.95);
      expect(rock).toBeLessThan(0.05);
    }
    expect(Math.max(...map.heights)).toBeGreaterThan(10); // Les collines, elles, restent.
  });
});

it.each([0, 770, 31_337])('le circuit de la démo reste roulant avec la graine %i, même en relief fort', (seed) => {
  const map = new Heightmap({ ...SETTINGS, seed, amplitude: 40 }, TRACK);
  for (let i = 0; i < 300; i += 1) {
    for (const side of [-3, 0, 3]) {
      const { x, z } = TRACK.point(i / 300, side);
      expect(map.sample(x, z).slope).toBeLessThan(14);
    }
  }
});

describe('collider du terrain', () => {
  it('coïncide avec la hauteur annoncée et avec le maillage affiché', async () => {
    const { physics, terrain } = await createWorld();
    physics.step(); // Rapier indexe les colliders au premier pas.
    for (const [x, z] of spots) {
      const hit = physics.raycast({ x, y: 100, z }, DOWN, 200);
      expect(hit && 100 - hit.distance).toBeCloseTo(terrain.height(x, z), 3);
    }
    // Au centre des triangles : comparer les seuls sommets ne verrait pas une diagonale inversée.
    const [corner, center] = [new Vector3(), new Vector3()];
    for (const tile of terrain.object.children as Mesh[]) {
      const { index, attributes } = tile.geometry;
      for (let i = 0; i < index!.count; i += 3 * 37) {
        center.set(0, 0, 0);
        for (let k = 0; k < 3; k += 1) center.add(corner.fromBufferAttribute(attributes.position as never, index!.getX(i + k)));
        center.divideScalar(3);
        const hit = physics.raycast({ x: center.x, y: 100, z: center.z }, DOWN, 200);
        expect(100 - hit!.distance).toBeCloseTo(center.y, 3);
      }
    }
  });

  it('est remplacé, sans doublon, quand la graine change', async () => {
    const { physics, terrain } = await createWorld();
    const { version } = terrain;
    const before = spots.map(([x, z]) => terrain.height(x, z));
    expect(terrain.tune({ grassColor: '#112233' })).toBe(false);
    expect(terrain.version).toBe(version);
    expect(terrain.tune({ seed: 8 })).toBe(true);
    expect(terrain.version).toBe(version + 1);
    physics.step();
    // Là où l'ancien sol était plus haut, un collider oublié arrêterait le rayon trop tôt.
    const lowered = spots.filter(([x, z], i) => terrain.height(x, z) < before[i]! - 1);
    expect(lowered.length).toBeGreaterThan(20);
    for (const [x, z] of lowered) {
      const hit = physics.raycast({ x, y: 100, z }, DOWN, 200);
      expect(100 - hit!.distance).toBeCloseTo(terrain.height(x, z), 3);
    }
  });

  it.each([7, 42, 1234])('porte une voiture lancée dans les collines (graine %i)', async (seed) => {
    const { physics, terrain } = await createWorld({ ...SETTINGS, seed, amplitude: 14 });
    const body = physics.add({
      type: 'dynamic',
      mass: 1100,
      centerOfMass: { x: 0, y: 0.36, z: 0 },
      position: { x: 0, y: terrain.height(0, 0) + 0.3, z: 0 },
      collider: { shape: 'box', center: { x: 0, y: 0.82, z: 0 }, size: { x: 1.7, y: 0.92, z: 4 } },
    });
    const wheels = [[1, 1], [-1, 1], [1, -1], [-1, -1]].map(([x, z]) => ({
      position: { x: x! * 0.77, y: 0.34, z: z! * 1.27 },
      radius: 0.34,
      steers: z! > 0,
      powered: true,
      handbrake: z! < 0,
    }));
    const vehicle = physics.addVehicle({ body, wheels });
    let [lowest, travelled] = [Infinity, 0];
    for (let i = 0; i < 12 * 60; i += 1) {
      vehicle.drive({ throttle: 1, steer: Math.sin(i / 90) * 0.4 });
      const { x, z } = body.position;
      physics.step();
      travelled += Math.hypot(body.position.x - x, body.position.z - z);
      lowest = Math.min(lowest, body.position.y - terrain.height(body.position.x, body.position.z));
    }
    expect(travelled).toBeGreaterThan(60);
    expect(lowest).toBeGreaterThan(-0.5); // Origine au ras des roues : une pente l'enfonce un peu, sans plus.
  });
});

describe('placement des plantes', () => {
  const map = new Heightmap(SETTINGS, PATH);
  const request: CellRequest = {
    seed: 7,
    species: 0,
    column: 0,
    row: 1,
    size: 60,
    tries: 600,
    habitat: { slope: [0, 12], height: [-10, 6], clearance: 8, clump: 0.3, scale: [0.5, 2] },
    limit: 200,
    sample: (x, z) => map.sample(x, z),
    clearings: [{ x: 30, z: 90, radius: 9 }],
  };
  const places = ({ matrices, count }: ReturnType<typeof growCell>) =>
    Array.from({ length: count }, (_, i) => new Vector3().setFromMatrixPosition(new Matrix4().fromArray(matrices, i * 16)));

  it('est identique pour une même graine, différent pour une autre', () => {
    const cell = growCell(request);
    expect(cell.count).toBeGreaterThan(50);
    expect(growCell(request)).toEqual(cell);
    expect(growCell({ ...request, seed: 8 }).matrices).not.toEqual(cell.matrices);
  });

  it('respecte pente, altitude, distance au chemin et zones nues', () => {
    for (const { x, y, z } of places(growCell(request))) {
      const { slope, height, path } = map.sample(x, z);
      expect(slope).toBeLessThanOrEqual(12);
      expect(height).toBeLessThanOrEqual(6);
      expect(path).toBeGreaterThanOrEqual(8);
      expect(Math.hypot(x - 30, z - 90)).toBeGreaterThanOrEqual(9);
      expect(y).toBeLessThanOrEqual(height);
      expect(y).toBeGreaterThan(height - 0.4);
    }
  });

  it('une zone vide ou remplit son cercle, et laisse le reste intact', () => {
    const plain = places(growCell(request));
    const center = plain[0]!;
    const radius = request.size / 4;
    const count = (list: typeof plain, isInside: boolean, share = 1) =>
      list.filter(({ x, z }) => Math.hypot(x - center.x, z - center.z) < radius * share === isInside).length;
    const withZone = (tries: number) => places(growCell({ ...request, zones: [{ x: center.x, z: center.z, radius, tries }] }));
    const [bare, dense] = [withZone(0), withZone(request.tries * 3)];
    // Le bord se fond sur 20 % du rayon : le cœur, lui, est vraiment nu.
    expect(count(bare, true, 0.75)).toBe(0);
    expect(count(dense, true)).toBeGreaterThan(count(plain, true) * 1.5);
    for (const list of [bare, dense]) expect(count(list, false)).toBe(count(plain, false));
  });

  it('ajoute des plantes sans déplacer les autres quand la densité monte', () => {
    const [few, many] = [growCell({ ...request, tries: 200 }), growCell(request)];
    expect(many.count).toBeGreaterThan(few.count);
    expect(many.matrices.slice(0, few.matrices.length)).toEqual(few.matrices);
  });
});

describe('végétation affichée', () => {
  const terrain = new Terrain(null, QUALITY_PRESETS.low, { settings: SETTINGS, path: PATH });
  const createCamera = (heading = 0) => {
    const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 500);
    camera.position.set(0, terrain.height(0, 0) + 2, 0);
    camera.lookAt(Math.sin(heading) * 10, camera.position.y, Math.cos(heading) * 10);
    return camera;
  };
  const plant = (tier: QualityTier, settings: Partial<VegetationSettings> = {}) => {
    const vegetation = new Vegetation(terrain, QUALITY_PRESETS[tier], { species: createSteppePlants(), settings }, () => null);
    vegetation.update(createCamera());
    return vegetation;
  };
  const meshes = (vegetation: Vegetation) => vegetation.object.children as InstancedMesh[];
  const visible = (mesh: InstancedMesh) =>
    Array.from({ length: mesh.count }, (_, i) => new Vector3().setFromMatrixPosition(new Matrix4().fromArray(mesh.instanceMatrix.array, i * 16)));

  it('affiche au moins 5 000 plantes en high, moins ailleurs, sans dépasser le plafond', () => {
    const [low, medium, high] = (['low', 'medium', 'high'] as const).map((tier) => plant(tier).instances) as [number, number, number];
    expect(high).toBeGreaterThanOrEqual(5000);
    expect(medium).toBeLessThan(high);
    expect(low).toBeLessThan(medium);
    expect(low).toBeGreaterThan(500);
    expect(high).toBeLessThanOrEqual(QUALITY_PRESETS.high.vegetationInstances);
    expect(low).toBeLessThanOrEqual(QUALITY_PRESETS.low.vegetationInstances);
  });

  it('suit la densité, jusqu’à zéro', () => {
    const vegetation = plant('medium');
    const full = vegetation.instances;
    vegetation.tune({ density: 0.5 });
    vegetation.update(createCamera());
    expect(vegetation.instances / full).toBeGreaterThan(0.4);
    expect(vegetation.instances / full).toBeLessThan(0.65);
    vegetation.tune({ density: 0 });
    vegetation.update(createCamera());
    expect(vegetation.instances).toBe(0);
  });

  it('réserve le modèle détaillé aux plantes proches', () => {
    const eye = createCamera().position;
    const vegetation = plant('high');
    for (const [i, { lods, lodDistances }] of createSteppePlants().entries()) {
      expect(lods.length).toBeGreaterThanOrEqual(2);
      const [detailed, simple] = meshes(vegetation).slice(i * 2, i * 2 + 2) as [InstancedMesh, InstancedMesh];
      expect(simple.geometry.attributes.position!.count).toBeLessThan(detailed.geometry.attributes.position!.count / 2);
      expect(simple.count).toBeGreaterThan(0);
      for (const at of visible(detailed)) expect(at.distanceTo(eye)).toBeLessThanOrEqual(lodDistances[0]!);
      for (const at of visible(simple)) expect(at.distanceTo(eye)).toBeGreaterThanOrEqual(lodDistances[0]!);
    }
  });

  it('écarte ce qui est derrière la caméra et suit sa rotation', () => {
    const vegetation = plant('high');
    const behind = () => meshes(vegetation).flatMap(visible).filter(({ z }) => z < -45).length;
    expect(behind()).toBe(0);
    vegetation.update(createCamera(Math.PI));
    expect(behind()).toBeGreaterThan(500);
  });

  it('ressème quand le relief change', () => {
    const ground = new Terrain(null, QUALITY_PRESETS.low, { settings: SETTINGS });
    const vegetation = new Vegetation(ground, QUALITY_PRESETS.low, { species: createSteppePlants() }, () => null);
    vegetation.update(createCamera());
    ground.tune({ seed: 55 });
    vegetation.update(createCamera());
    for (const { x, y, z } of meshes(vegetation).flatMap(visible)) expect(Math.abs(y - ground.height(x, z))).toBeLessThan(0.5);
  });
});
