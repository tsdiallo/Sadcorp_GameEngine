import { describe, expect, it } from 'vitest';
import { FixedLoop } from '../engine/core/fixed-loop.ts';

function simulate(fps: number, seconds: number) {
  const deltas: number[] = [];
  const loop = new FixedLoop((dt) => deltas.push(dt));
  for (let frame = 0; frame <= fps * seconds; frame += 1) loop.advance((frame * 1000) / fps);
  return { loop, deltas };
}

describe('FixedLoop', () => {
  it.each([20, 30, 60, 75, 144, 240])('simule à 60 Hz quand le rendu est à %i FPS', (fps) => {
    const { loop, deltas } = simulate(fps, 10);
    expect(Math.abs(loop.steps - 600)).toBeLessThanOrEqual(1);
    expect(new Set(deltas)).toEqual(new Set([1 / 60]));
    expect(loop.droppedMs).toBe(0);
  });

  it('abandonne le temps en trop après un gros à-coup', () => {
    const loop = new FixedLoop(() => {});
    loop.advance(0);
    loop.advance(5000);
    expect(loop.steps).toBeLessThanOrEqual(6);
    expect(loop.droppedMs).toBe(4900);
  });

  it('ne fait aucun pas à la première image ni si le temps recule', () => {
    const loop = new FixedLoop(() => {});
    loop.advance(123_456);
    loop.advance(100);
    expect(loop.steps).toBe(0);
  });

  it('est déterministe pour une même suite de timestamps', () => {
    const run = () => {
      const loop = new FixedLoop(() => {});
      return [0, 7, 31, 32, 90, 400, 405, 433].map((t) => [loop.advance(t), loop.steps]);
    };
    expect(run()).toEqual(run());
  });

  it('retourne un alpha toujours compris dans [0, 1[', () => {
    const loop = new FixedLoop(() => {});
    for (let t = 0; t < 3000; t += 6.94) {
      const alpha = loop.advance(t);
      expect(alpha).toBeGreaterThanOrEqual(0);
      expect(alpha).toBeLessThan(1);
    }
  });
});
