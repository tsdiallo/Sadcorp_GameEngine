import { Object3D } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import type { Collider } from '../engine/assets/collider.ts';
import { FixedLoop } from '../engine/core/fixed-loop.ts';
import { RapierPhysics } from '../engine/physics/physics.ts';

const box = (x: number, y: number, z: number): Collider => ({
  shape: 'box',
  center: { x: 0, y: y / 2, z: 0 },
  size: { x, y, z },
});
const capsule: Collider = { shape: 'capsule', center: { x: 0, y: 0.75, z: 0 }, radius: 0.35, height: 1.5 };

async function world(gravity = -10) {
  const physics = await RapierPhysics.create({ gravity });
  physics.add({ type: 'fixed', collider: box(40, 1, 40), position: { x: 0, y: -1, z: 0 } });
  return physics;
}

/** Même scène jouée avec une séquence d'images donnée ; retourne la trajectoire pas à pas. */
async function play(frameMs: (index: number) => number, steps: number) {
  const physics = await world();
  const bodies = [0, 1, 2].map((i) =>
    physics.add({ type: 'dynamic', collider: box(1, 1, 1), position: { x: i * 0.3, y: 1 + i * 2, z: 0 } }),
  );
  const trace: number[] = [];
  const loop = new FixedLoop(() => {
    if (loop.steps > steps) return;
    physics.step();
    for (const { position, rotation } of bodies) trace.push(position.x, position.y, position.z, rotation.x);
  });
  for (let now = 0, i = 0; loop.steps < steps; now += frameMs(i), i += 1) loop.advance(now);
  physics.dispose();
  return trace;
}

describe('physique au pas fixe', () => {
  it('suit la chute libre théorique', async () => {
    const physics = await world();
    const ball = physics.add({ type: 'dynamic', collider: box(1, 1, 1), position: { x: 0, y: 20, z: 0 } });
    for (let i = 0; i < 60; i += 1) physics.step();
    expect(ball.position.y).toBeCloseTo(15, 0);
    expect(ball.velocity.y).toBeCloseTo(-10, 1);
  });

  it('pose un objet sur sa base, sans traverser le sol même très vite', async () => {
    const physics = await world();
    const slow = physics.add({ type: 'dynamic', collider: box(1, 1, 1), position: { x: 0, y: 3, z: 0 } });
    const fast = physics.add({ type: 'dynamic', collider: box(0.2, 0.2, 0.2), upright: true, position: { x: 5, y: 30, z: 0 } });
    fast.setVelocity({ x: 0, y: -400, z: 0 });
    for (let i = 0; i < 180; i += 1) physics.step();
    expect(slow.position.y).toBeCloseTo(0, 1);
    expect(fast.position.y).toBeCloseTo(0, 1);
  });

  it('donne exactement la même trajectoire à 144, 60, 20 FPS et avec un framerate irrégulier', async () => {
    const steps = 240;
    const reference = await play(() => 1000 / 60, steps);
    expect(reference).toHaveLength(steps * 12);
    expect(await play(() => 1000 / 144, steps)).toEqual(reference);
    expect(await play(() => 50, steps)).toEqual(reference);
    expect(await play((i) => 5 + ((i * 37) % 180), steps)).toEqual(reference);
  });

  it("interpole l'objet 3D entre deux pas et le suit après une téléportation", async () => {
    const physics = await world();
    const object = new Object3D();
    object.position.set(0, 10, 0);
    const body = physics.add({ type: 'dynamic', collider: box(1, 1, 1), object });
    physics.step();
    const before = body.position.y;
    physics.step();
    physics.interpolate(0.5);
    expect(object.position.y).toBeCloseTo((before + body.position.y) / 2, 6);
    body.teleport({ x: 3, y: 5, z: 0 });
    physics.interpolate(0);
    expect(object.position.toArray()).toEqual([3, 5, 0]);
  });

  it('signale les impacts avec la vitesse de rapprochement', async () => {
    const physics = await world();
    const crate = physics.add({ type: 'dynamic', collider: box(1, 1, 1), position: { x: 0, y: 5, z: 0 } });
    const speeds: number[] = [];
    crate.onImpact(({ speed }) => speeds.push(speed));
    for (let i = 0; i < 90; i += 1) physics.step();
    expect(speeds[0]).toBeGreaterThan(9);
    expect(speeds[0]).toBeLessThan(10.5);
  });

  it('laisse un personnage pousser une caisse sans la traverser', async () => {
    const physics = await world(-24);
    const walker = physics.add({ type: 'dynamic', collider: capsule, upright: true, friction: 0, mass: 70 });
    const crate = physics.add({ type: 'dynamic', collider: box(1, 1, 1), mass: 25, position: { x: 1.5, y: 0, z: 0 } });
    for (let i = 0; i < 60; i += 1) {
      walker.setVelocity({ x: 4, y: walker.velocity.y, z: 0 });
      physics.step();
    }
    expect(crate.position.x).toBeGreaterThan(3);
    expect(crate.position.x - walker.position.x).toBeGreaterThan(0.75);
  });

  it('distingue le sol d’un mur', async () => {
    const physics = await world();
    physics.add({ type: 'fixed', collider: box(1, 4, 4), position: { x: 0.85, y: 3, z: 0 } });
    const standing = physics.add({ type: 'dynamic', collider: capsule, upright: true, position: { x: -4, y: 0, z: 0 } });
    const againstWall = physics.add({ type: 'dynamic', collider: capsule, upright: true, position: { x: 0, y: 3.5, z: 0 } });
    physics.step();
    expect(physics.isGrounded(standing)).toBe(true);
    expect(physics.isGrounded(againstWall)).toBe(false);
  });

  it('réveille les objets endormis quand la gravité change', async () => {
    const physics = await world();
    const crate = physics.add({ type: 'dynamic', collider: box(1, 1, 1) });
    for (let i = 0; i < 300; i += 1) physics.step();
    expect(crate.raw.isSleeping()).toBe(true);
    physics.gravity = 5;
    for (let i = 0; i < 60; i += 1) physics.step();
    expect(crate.position.y).toBeGreaterThan(1);
  });

  it('lance un rayon en ignorant un corps ou les objets mobiles', async () => {
    const physics = await world();
    const crate = physics.add({ type: 'dynamic', collider: box(1, 1, 1) });
    physics.step();
    const from = { x: 0, y: 5, z: 0 };
    const down = { x: 0, y: -1, z: 0 };
    expect(physics.raycast(from, down, 10)?.body).toBe(crate);
    expect(physics.raycast(from, down, 10, { ignore: crate })?.distance).toBeCloseTo(5, 3);
    expect(physics.raycast(from, down, 10, { fixedOnly: true })?.distance).toBeCloseTo(5, 3);
    physics.remove(crate);
    physics.step();
    expect(physics.raycast(from, down, 3)).toBeNull();
  });
});
