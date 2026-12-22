import { Group, Quaternion } from 'three';
import { afterEach, expect, test } from 'vitest';
import { createTerrainGeometry, splitTerrain, type TerrainShape } from '../engine/assets/terrain-geometry.ts';
import { RapierPhysics } from '../engine/physics/physics.ts';
import type { VehicleControls } from '../engine/physics/vehicle.ts';

const worlds: RapierPhysics[] = [];
afterEach(() => worlds.splice(0).forEach((world) => world.dispose()));

const FLAT: TerrainShape = { size: 400, segments: 20, height: () => 0 };

async function createCar(terrain: TerrainShape = FLAT) {
  const physics = await RapierPhysics.create({ gravity: -14 });
  worlds.push(physics);
  physics.addTerrain({ ...terrain, friction: 1 });
  const body = physics.add({
    type: 'dynamic',
    mass: 1100,
    centerOfMass: { x: 0, y: 0.36, z: 0 },
    position: { x: 0, y: terrain.height(0, 0) + 0.05, z: 0 },
    collider: { shape: 'box', center: { x: 0, y: 0.82, z: 0 }, size: { x: 1.7, y: 0.92, z: 4 } },
  });
  const wheel = new Group();
  const wheels = [[1, 1], [-1, 1], [1, -1], [-1, -1]].map(([x, z], i) => ({
    position: { x: x! * 0.77, y: 0.34, z: z! * 1.27 },
    radius: 0.34,
    steers: z! > 0,
    powered: true,
    handbrake: z! < 0,
    ...(i === 0 && { object: wheel }),
  }));
  const vehicle = physics.addVehicle({ body, wheels });
  const drive = (seconds: number, controls: VehicleControls) => {
    for (let i = 0; i < seconds * 60; i += 1) {
      vehicle.drive(controls);
      physics.step();
    }
  };
  return { physics, vehicle, body, wheel, drive };
}

test('au repos, la voiture tient sur ses roues à la hauteur du modèle', async () => {
  const { vehicle, body, drive } = await createCar();
  drive(2, { throttle: 0, steer: 0 });
  expect(vehicle.wheelsOnGround).toBe(4);
  expect(Math.abs(body.position.y)).toBeLessThan(0.02);
  expect(Math.abs(vehicle.speed)).toBeLessThan(0.05);
});

test('accélère, plafonne, freine puis recule', async () => {
  const { vehicle, drive } = await createCar();
  drive(1, { throttle: 1, steer: 0 });
  expect(vehicle.speed).toBeGreaterThan(8);
  drive(4, { throttle: 1, steer: 0 });
  expect(vehicle.speed).toBeLessThanOrEqual(30);
  drive(0.5, { throttle: -1, steer: 0 });
  expect(vehicle.isBraking).toBe(true);
  drive(3, { throttle: -1, steer: 0 });
  expect(vehicle.speed).toBeLessThan(-3);
});

test('braque du bon côté sans se retourner', async () => {
  for (const steer of [1, -1]) {
    const { vehicle, body, drive } = await createCar();
    drive(3, { throttle: 1, steer: 0 });
    drive(0.8, { throttle: 1, steer });
    expect(Math.sign(vehicle.heading)).toBe(-steer);
    const { x, z } = body.rotation;
    expect(1 - 2 * (x * x + z * z)).toBeGreaterThan(0.95);
  }
});

test('le frein à main fait glisser sans finir en tête-à-queue', async () => {
  const { vehicle, drive } = await createCar();
  drive(2.5, { throttle: 1, steer: 0 });
  drive(0.6, { throttle: 0.8, steer: -0.7, handbrake: true });
  expect(vehicle.slip).toBeGreaterThan(2);
  drive(1, { throttle: 1, steer: 0 });
  expect(vehicle.slip).toBeLessThan(2);
  expect(vehicle.speed).toBeGreaterThan(8);
});

test('anime la roue : elle roule et braque', async () => {
  const { physics, vehicle, wheel, drive } = await createCar();
  drive(0.5, { throttle: 1, steer: 1 });
  physics.interpolate(1);
  expect(wheel.quaternion.angleTo(new Quaternion())).toBeGreaterThan(0.2);
  vehicle.reset();
  physics.interpolate(1);
  expect(wheel.quaternion.angleTo(new Quaternion())).toBeCloseTo(0);
});

test('deux trajets identiques donnent le même état au bit près', async () => {
  const run = async () => {
    const { body, drive } = await createCar();
    drive(2, { throttle: 1, steer: 0.3 });
    drive(0.5, { throttle: 1, steer: -1, handbrake: true });
    return [...body.position.toArray(), ...body.rotation.toArray()];
  };
  expect(await run()).toEqual(await run());
});

test('la physique du relief suit exactement le maillage affiché', async () => {
  const terrain: TerrainShape = { size: 40, segments: 10, height: (x, z) => 2 * Math.sin(x * 0.4) + z * z * 0.01 };
  const { physics } = await createCar(terrain);
  physics.step();
  const { position } = createTerrainGeometry(terrain).attributes;
  const side = terrain.segments + 1;
  const height = (row: number, column: number) => position!.getY(row * side + column);
  for (const [row, column] of [[1, 2], [3, 7], [8, 4], [9, 9]] as const) {
    // Milieu de la diagonale : c'est là que deux découpages différents divergent.
    const [x, z] = [(column + 0.5) * 4 - 20, (row + 0.5) * 4 - 20];
    const hit = physics.raycast({ x, y: 50, z }, { x: 0, y: -1, z: 0 }, 100);
    expect(50 - hit!.distance).toBeCloseTo((height(row, column) + height(row + 1, column + 1)) / 2, 3);
  }
});

test('les tuiles couvrent tout le relief, chacune avec ses propres limites', () => {
  const terrain = createTerrainGeometry({ size: 90, segments: 9, height: (x) => x });
  const tiles = splitTerrain(terrain, 3);
  expect(tiles.reduce((total, tile) => total + tile.index!.count, 0)).toBe(terrain.index!.count);
  expect(tiles[0]!.boundingBox!.max.x).toBeCloseTo(-15);
  expect(tiles[0]!.boundingSphere!.radius).toBeLessThan(40);
});
