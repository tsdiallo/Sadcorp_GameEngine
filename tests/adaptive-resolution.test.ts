import { describe, expect, it } from 'vitest';
import { AdaptiveResolution } from '../engine/gpu/adaptive-resolution.ts';

/** Joue `seconds` secondes ; `cost` donne la durée d'une image selon la résolution. Retourne les changements. */
function play(resolution: AdaptiveResolution, clock: { ms: number }, seconds: number, cost: (scale: number) => number): number[] {
  const changes: number[] = [];
  for (const end = clock.ms + seconds * 1000; clock.ms < end; clock.ms += cost(resolution.scale)) {
    if (resolution.frame(clock.ms)) changes.push(resolution.scale);
  }
  return changes;
}

describe('AdaptiveResolution', () => {
  it('ne touche à rien à 60 FPS', () => {
    const resolution = new AdaptiveResolution();
    expect(play(resolution, { ms: 0 }, 60, () => 1000 / 60)).toEqual([]);
    expect(resolution.scale).toBe(1);
  });

  it('baisse jusqu’à retrouver la fluidité, sans aller plus loin', () => {
    const resolution = new AdaptiveResolution();
    const gpu = (scale: number) => Math.max(1000 / 60, 26 * scale ** 2);
    expect(play(resolution, { ms: 0 }, 8, gpu)).toEqual([0.85]);
  });

  it('remonte quand la scène s’allège', () => {
    const resolution = new AdaptiveResolution();
    const clock = { ms: 0 };
    play(resolution, clock, 6, (scale) => Math.max(1000 / 60, 40 * scale ** 2));
    expect(resolution.scale).toBeLessThan(0.8);
    play(resolution, clock, 60, () => 1000 / 60);
    expect(resolution.scale).toBe(1);
  });

  it('espace ses essais au lieu d’osciller', () => {
    const resolution = new AdaptiveResolution();
    const changes = play(resolution, { ms: 0 }, 300, (scale) => Math.max(1000 / 60, 26 * scale ** 2));
    expect(changes.length).toBeLessThanOrEqual(11);
    expect(resolution.scale).toBeGreaterThanOrEqual(0.85);
  });

  it('rend la résolution si le processeur est en cause', () => {
    const resolution = new AdaptiveResolution();
    expect(play(resolution, { ms: 0 }, 5, () => 30)).toEqual([0.85, 1]);
  });

  it('ignore un onglet masqué et une mise en pause', () => {
    const resolution = new AdaptiveResolution();
    expect(play(resolution, { ms: 0 }, 20, () => 1000)).toEqual([]);
    for (let ms = 0; ms < 5000; ms += 30) {
      resolution.hold();
      expect(resolution.frame(ms)).toBe(false);
    }
  });
});
