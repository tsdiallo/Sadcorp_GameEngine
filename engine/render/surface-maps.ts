import {
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  RepeatWrapping,
  RGBAFormat,
  UnsignedByteType,
} from 'three/webgpu';
import { createRandom } from '../world/random.ts';

/** Matières générées : roche, terre battue, bois, métal brossé, grain fin (plastique, caoutchouc, toile). */
export type SurfaceKind = 'rock' | 'soil' | 'wood' | 'metal' | 'grain';

/** Champ carré répétable, valeurs entre 0 et 1. */
type Field = Float32Array;
/** Relief et écart de rugosité (entre -1 et 1) de chaque pixel de la tuile. */
interface Relief {
  readonly height: Field;
  readonly rough: Field;
}

const wrap = (value: number, size: number) => ((value % size) + size) % size;
const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/**
 * Bruits de plus en plus fins, superposés. Chaque couche est agrandie d'un bloc, poids calculés une fois par
 * colonne : bien plus rapide qu'un bruit évalué pixel par pixel.
 */
function layered(random: () => number, size: number, cells: number, octaves: number, gain = 0.5, stretch = 1): Field {
  const field = new Float32Array(size * size);
  let total = 0;
  for (let octave = 0; octave < octaves; octave += 1) {
    const columns = Math.min(size, cells * 2 ** octave);
    const rows = Math.min(size, Math.max(1, Math.round(cells * stretch)) * 2 ** octave);
    const values = Float32Array.from({ length: columns * rows }, random);
    const share = gain ** octave;
    total += share;
    const axis = (count: number) =>
      Array.from({ length: size }, (_, i) => {
        const at = ((i + 0.5) / size) * count;
        const t = at - Math.floor(at);
        return { from: Math.floor(at), to: (Math.floor(at) + 1) % count, t: t * t * (3 - 2 * t) };
      });
    const [across, down] = [axis(columns), axis(rows)];
    const lefts = Int32Array.from(across, ({ from }) => from);
    const rights = Int32Array.from(across, ({ to }) => to);
    const blends = Float32Array.from(across, ({ t }) => t);
    for (let y = 0; y < size; y += 1) {
      const { from, to, t } = down[y]!;
      const [top, bottom, line] = [from * columns, to * columns, y * size];
      for (let x = 0; x < size; x += 1) {
        const l = lefts[x]!;
        const r = rights[x]!;
        const k = blends[x]!;
        const a = values[top + l]! + (values[top + r]! - values[top + l]!) * k;
        const b = values[bottom + l]! + (values[bottom + r]! - values[bottom + l]!) * k;
        field[line + x]! += (a + (b - a) * t) * share;
      }
    }
  }
  for (let i = 0; i < field.length; i += 1) field[i]! /= total;
  return field;
}

/** Relit un champ à une position décalée, en pixels. Sans tableau temporaire : appelé à chaque pixel. */
function read(field: Field, size: number, x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const left = wrap(ix, size);
  const right = left + 1 === size ? 0 : left + 1;
  const row = wrap(iy, size);
  const top = row * size;
  const bottom = row + 1 === size ? 0 : top + size;
  const a = field[top + left]! + (field[top + right]! - field[top + left]!) * fx;
  const b = field[bottom + left]! + (field[bottom + right]! - field[bottom + left]!) * fx;
  return a + (b - a) * (y - iy);
}

/** Cailloux aplatis de tailles variées, posés au hasard. `ragged` casse leur contour. */
function pebbles(random: () => number, size: number, count: number, ragged: Field): Field {
  const field = new Float32Array(size * size);
  for (let i = 0; i < count; i += 1) {
    const [cx, cy, turn, squash] = [random() * size, random() * size, random() * Math.PI, 0.55 + 0.45 * random()];
    const radius = size * (0.004 + 0.02 * random() ** 3);
    const [cos, sin, reach] = [Math.cos(turn), Math.sin(turn), Math.ceil(radius * 1.5)];
    for (let dy = -reach; dy <= reach; dy += 1) {
      for (let dx = -reach; dx <= reach; dx += 1) {
        const at = wrap(Math.floor(cy) + dy, size) * size + wrap(Math.floor(cx) + dx, size);
        const distance = Math.hypot(dx * cos + dy * sin, (dy * cos - dx * sin) / squash) / radius;
        const edge = distance + (ragged[at]! - 0.5) * 1.3;
        if (edge < 1) field[at] = Math.max(field[at]!, Math.min(0.7, 1 - edge) * (radius / size) * 55);
      }
    }
  }
  return field;
}

type Recipe = { readonly size: number; readonly strength: number; bake(random: () => number, size: number): Relief };

/** Applique `shade` à chaque pixel ; il écrit lui-même dans le relief. */
function build(size: number, shade: (relief: Relief, i: number, x: number, y: number) => void): Relief {
  const relief: Relief = { height: new Float32Array(size * size), rough: new Float32Array(size * size) };
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) shade(relief, y * size + x, x, y);
  return relief;
}

const RECIPES: Readonly<Record<SurfaceKind, Recipe>> = {
  rock: {
    size: 512,
    strength: 9,
    bake(random, size) {
      const [bend, mass, veins, grit] = [
        layered(random, size, 3, 3), layered(random, size, 4, 7, 0.55), layered(random, size, 5, 5), layered(random, size, 48, 3, 0.7),
      ];
      return build(size, ({ height, rough }, i, x, y) => {
        const shift = (bend[i]! - 0.5) * 0.12 * size;
        // Fissures : là où le bruit croise sa moyenne, la roche se creuse.
        const crack = 1 - clamp01(Math.abs(read(veins, size, x + shift, y - shift) - 0.5) * 16);
        height[i] = read(mass, size, x + shift, y + shift) * 0.78 + grit[i]! * 0.14 - crack * crack * 0.16;
        rough[i] = grit[i]! - 0.5 + crack * 0.4;
      });
    },
  },
  soil: {
    size: 512,
    strength: 5,
    bake(random, size) {
      const [clods, dust] = [layered(random, size, 6, 6, 0.6), layered(random, size, 90, 2)];
      const stones = pebbles(random, size, 700, dust);
      return build(size, ({ height, rough }, i) => {
        const stone = stones[i]!;
        height[i] = clods[i]! * 0.55 + dust[i]! * 0.1 + stone * 0.24;
        rough[i] = stone > 0.05 ? -0.35 : dust[i]! - 0.4;
      });
    },
  },
  wood: {
    size: 512,
    strength: 3.5,
    bake(random, size) {
      const [warp, fibers, pores] = [
        layered(random, size, 3, 3), layered(random, size, 2, 5, 0.65, 14), layered(random, size, 5, 3, 0.6, 26),
      ];
      return build(size, ({ height, rough }, i, x, y) => {
        const line = y + (warp[i]! - 0.5) * 0.05 * size;
        const fiber = read(fibers, size, x, line);
        const pore = clamp01((read(pores, size, x, line) - 0.58) * 6);
        height[i] = fiber * 0.8 - pore * 0.22;
        rough[i] = pore * 0.8 + (fiber - 0.5) * 0.8;
      });
    },
  },
  metal: {
    size: 256,
    strength: 0.9,
    bake(random, size) {
      const [brush, wear, stain] = [
        layered(random, size, 2, 4, 0.8, 24), layered(random, size, 5, 5, 0.6), layered(random, size, 24, 3),
      ];
      return build(size, ({ height, rough }, i) => {
        height[i] = brush[i]! * 0.6 + stain[i]! * 0.25;
        rough[i] = (wear[i]! - 0.5) * 1.9 + (brush[i]! - 0.5) * 0.5;
      });
    },
  },
  grain: {
    size: 256,
    strength: 1.6,
    bake(random, size) {
      const [bumps, wear] = [layered(random, size, 40, 3, 0.6), layered(random, size, 4, 4)];
      return build(size, ({ height, rough }, i) => {
        height[i] = bumps[i]!;
        rough[i] = (wear[i]! - 0.5) * 1.6;
      });
    },
  },
};

/**
 * Pixels d'une matière : normale (rg), rugosité (b, neutre à 128) et creux (a, 255 en saillie).
 * Les quatre données tiennent dans une texture, donc une seule lecture par le GPU.
 */
export function bakeSurface(kind: SurfaceKind, detail = 1): { readonly size: number; readonly data: Uint8Array } {
  const { size: fullSize, strength, bake } = RECIPES[kind];
  const size = Math.round(fullSize * detail);
  const { height: heights, rough } = bake(createRandom(97 + kind.length * 13), size);
  const data = new Uint8Array(size * size * 4);
  let [low, high] = [Infinity, -Infinity];
  for (let i = 0; i < heights.length; i += 1) {
    data[i * 4 + 2] = Math.round(clamp01(0.5 + rough[i]! * 0.5) * 255);
    low = Math.min(low, heights[i]!);
    high = Math.max(high, heights[i]!);
  }
  const reach = Math.max(1e-6, high - low);
  const at = (x: number, y: number) => heights[wrap(y, size) * size + wrap(x, size)]!;
  const slope = (strength * size) / 512;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = (at(x - 1, y) - at(x + 1, y)) * slope;
      const dy = (at(x, y - 1) - at(x, y + 1)) * slope;
      const length = Math.hypot(dx, dy, 1);
      const i = (y * size + x) * 4;
      data[i] = Math.round((dx / length) * 127 + 128);
      data[i + 1] = Math.round((dy / length) * 127 + 128);
      data[i + 3] = Math.round(((at(x, y) - low) / reach) * 255);
    }
  }
  return { size, data };
}

const cache = new Map<string, DataTexture>();

/** Texture d'une matière, générée à la première demande puis partagée. Deux fois plus petite sans `isDetailed`. */
export function surfaceTexture(kind: SurfaceKind, isDetailed: boolean): DataTexture {
  const key = `${kind} ${isDetailed}`;
  let texture = cache.get(key);
  if (!texture) {
    const { size, data } = bakeSurface(kind, isDetailed ? 1 : 0.5);
    texture = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
    texture.name = `Matière ${kind}`;
    texture.wrapS = texture.wrapT = RepeatWrapping;
    texture.magFilter = LinearFilter;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.anisotropy = isDetailed ? 8 : 2;
    texture.needsUpdate = true;
    cache.set(key, texture);
  }
  return texture;
}
