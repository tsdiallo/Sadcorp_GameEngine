import { describe, expect, it } from 'vitest';
import { analyzePanorama } from '../engine/assets/load-hdri.ts';
import { keptHorizon } from '../engine/render/atmosphere.ts';
import { QUALITY_PRESETS } from '../engine/gpu/quality.ts';
import { bakeSurface, type SurfaceKind } from '../engine/render/surface-maps.ts';

const KINDS: readonly SurfaceKind[] = ['rock', 'soil', 'wood', 'metal', 'grain'];

describe('bakeSurface', () => {
  it.each(KINDS)('%s : même texture à chaque génération', (kind) => {
    expect(bakeSurface(kind, 0.25).data).toEqual(bakeSurface(kind, 0.25).data);
  });

  it.each(KINDS)('%s : normales unitaires, sans penchant, et relief sur toute l’échelle', (kind) => {
    const { size, data } = bakeSurface(kind, 0.5);
    let [x, y, low, high, steepest] = [0, 0, 255, 0, 0];
    for (let i = 0; i < data.length; i += 4) {
      const [nx, ny] = [(data[i]! - 128) / 127, (data[i + 1]! - 128) / 127];
      x += nx;
      y += ny;
      steepest = Math.max(steepest, Math.hypot(nx, ny));
      low = Math.min(low, data[i + 3]!);
      high = Math.max(high, data[i + 3]!);
    }
    expect(Math.abs(x) / size ** 2).toBeLessThan(0.02);
    expect(Math.abs(y) / size ** 2).toBeLessThan(0.02);
    expect(steepest).toBeLessThanOrEqual(1.01);
    expect([low, high]).toEqual([0, 255]);
  });

  it.each(KINDS)('%s : les bords se raccordent', (kind) => {
    const { size, data } = bakeSurface(kind, 0.5);
    const at = (px: number, py: number) => data[(py * size + px) * 4 + 3]!;
    const gap = (a: number, b: number) =>
      Array.from({ length: size }, (_, i) => Math.abs(at(a, i) - at(b, i)) + Math.abs(at(i, a) - at(i, b)))
        .reduce((sum, value) => sum + value, 0) / size;
    const inside = Array.from({ length: size - 1 }, (_, i) => gap(i, i + 1));
    expect(gap(size - 1, 0)).toBeLessThanOrEqual(Math.max(...inside) * 1.2);
  });
});

describe('analyzePanorama', () => {
  it('retrouve le soleil et la luminosité du ciel et du sol', () => {
    const [width, height] = [360, 180];
    const [column, row] = [90, 70]; // 20° au-dessus de l'horizon
    const data = new Float32Array(width * height * 4);
    for (let i = 0; i < width * height; i += 1) data.fill(i < (width * height) / 2 ? 0.8 : 0.2, i * 4, i * 4 + 4);
    data.fill(5000, (row * width + column) * 4, (row * width + column) * 4 + 4);
    const found = analyzePanorama(data, width, height, (value) => value);
    expect((found.sunElevation * 180) / Math.PI).toBeCloseTo(19.5, 0);
    expect(found.skyLuminance).toBeGreaterThan(0.7);
    expect(found.groundLuminance).toBeCloseTo(0.2, 1);
  });
});

describe('paliers de rendu', () => {
  it('ne coûtent jamais plus cher que le palier supérieur', () => {
    const { low, medium, high } = QUALITY_PRESETS;
    for (const key of ['occlusionSamples', 'contactShadowSteps', 'motionBlurSamples', 'maxPixelRatio', 'shadowMapSize'] as const) {
      expect(low[key]).toBeLessThan(medium[key]);
      expect(medium[key]).toBeLessThan(high[key]);
    }
    expect([low.postProcess, medium.postProcess, high.postProcess]).toEqual([false, true, true]);
  });
});

describe('keptHorizon', () => {
  const degrees = (value: number) => (value * Math.PI) / 180;

  it("garde les arbres de l'horizon à leur taille quand le soleil est relevé", () => {
    const kept = keptHorizon(degrees(58), degrees(10));
    expect(kept).toBeGreaterThan(degrees(3.2)); // cime des arbres de quarry_01
    expect(kept).toBeLessThan(degrees(10)); // sous le soleil, sinon l'étirement n'a plus de place
  });

  it('reste sous un soleil photographié très bas', () => {
    expect(keptHorizon(degrees(58), degrees(2))).toBeCloseTo(degrees(1));
  });

  it('ne touche à rien quand le soleil est abaissé', () => {
    expect(keptHorizon(degrees(4), degrees(10))).toBe(0);
  });
});
