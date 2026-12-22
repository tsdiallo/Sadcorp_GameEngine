import { THREE, type TerrainShape } from '@engine';

const { clamp, lerp, smoothstep } = THREE.MathUtils;

export const TRACK_HALF_WIDTH = 3.6; // m
/** Départ, face à +Z, au milieu de la ligne droite. */
export const START = { x: 46, z: -30 } as const;

const CURVE = new THREE.CatmullRomCurve3(
  [
    [46, -48], [46, -10], [46, 32], [34, 70], [0, 86], [-32, 66], [-32, 30], [-56, -4], [-46, -46], [-8, -56], [18, -86], [42, -78],
  ].map(([x, z]) => new THREE.Vector3(x, 0, z)),
  true,
  'centripetal',
);
const SAMPLES = 480;
const COARSE = 8;
const points = CURVE.getSpacedPoints(SAMPLES).slice(0, SAMPLES);

/** Suite pseudo-aléatoire reproductible : le décor est identique à chaque lancement. */
export function createRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Point de la piste, `at` de 0 à 1, décalé de `side` mètres vers la droite du sens de course. */
export function trackPoint(at: number, side = 0): { x: number; z: number; heading: number } {
  const { x, z } = CURVE.getPointAt(((at % 1) + 1) % 1);
  const tangent = CURVE.getTangentAt(((at % 1) + 1) % 1);
  return { x: x - tangent.z * side, z: z + tangent.x * side, heading: Math.atan2(tangent.x, tangent.z) };
}

/** Écart signé à l'axe de la piste, en mètres. */
export function trackOffset(x: number, z: number): number {
  const distance = (i: number) => Math.hypot(points[i]!.x - x, points[i]!.z - z);
  let best = 0;
  for (let i = 0; i < SAMPLES; i += COARSE) if (distance(i) < distance(best)) best = i;
  const center = best;
  for (let k = -COARSE; k <= COARSE; k += 1) {
    const i = (center + k + SAMPLES) % SAMPLES;
    if (distance(i) < distance(best)) best = i;
  }
  const [from, to] = [points[(best - 1 + SAMPLES) % SAMPLES]!, points[(best + 1) % SAMPLES]!];
  const length = Math.hypot(to.x - from.x, to.z - from.z);
  const { x: px, z: pz } = points[best]!;
  const side = ((to.x - from.x) * (z - pz) - (to.z - from.z) * (x - px)) / length;
  const reach = distance(best);
  return Math.abs(side) < 0.001 ? reach : Math.sign(side) * Math.max(Math.abs(side), reach > 6 ? reach : 0);
}

const lattice = (x: number, z: number) => {
  let h = Math.imul(x, 374761393) + Math.imul(z, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
/** Bruit lisse de 0 à 1. */
export function noise(x: number, z: number): number {
  const [ix, iz] = [Math.floor(x), Math.floor(z)];
  const [fx, fz] = [smoothstep(x - ix, 0, 1), smoothstep(z - iz, 0, 1)];
  return lerp(
    lerp(lattice(ix, iz), lattice(ix + 1, iz), fx),
    lerp(lattice(ix, iz + 1), lattice(ix + 1, iz + 1), fx),
    fz,
  );
}

/** Dune : pente douce au vent, crête marquée. */
const dune = (x: number, z: number) => {
  const warp = noise(x / 60 + 9, z / 60 + 4) * 3;
  const wave = noise(x / 34 + warp, z / 52 + 20);
  return (1 - Math.abs(2 * wave - 1)) ** 1.6;
};

/** Relief : piste presque plate, dunes autour, cuvette qui ferme l'horizon. */
export const TERRAIN: TerrainShape = {
  size: 440,
  segments: 180,
  height(x, z) {
    const swell = 1.6 * noise(x / 48 + 3, z / 48 + 7);
    const offset = Math.abs(trackOffset(x, z));
    const berm = 0.35 * Math.exp(-(((offset - 5.4) / 1.1) ** 2));
    const dunes = 5.5 * dune(x, z) * smoothstep(offset, 7, 38);
    const rim = 20 * smoothstep(Math.hypot(x, z) + 26 * noise(x / 40, z / 40), 135, 215);
    return swell + berm + dunes + rim;
  },
};

export const groundAt = (x: number, z: number) => {
  // Interpole les mêmes mailles que le rendu et la physique : rien ne flotte ni ne s'enfonce.
  const cell = TERRAIN.size / TERRAIN.segments;
  const [u, v] = [(x + TERRAIN.size / 2) / cell, (z + TERRAIN.size / 2) / cell];
  const [iu, iv] = [Math.floor(u), Math.floor(v)];
  const [fu, fv] = [clamp(u - iu, 0, 1), clamp(v - iv, 0, 1)];
  const at = (du: number, dv: number) =>
    TERRAIN.height((iu + du) * cell - TERRAIN.size / 2, (iv + dv) * cell - TERRAIN.size / 2);
  const [a, d] = [at(0, 0), at(1, 1)];
  if (fv > fu) {
    const b = at(0, 1);
    return a + (b - a) * fv + (d - b) * fu;
  }
  const c = at(1, 0);
  return a + (c - a) * fu + (d - c) * fv;
};
