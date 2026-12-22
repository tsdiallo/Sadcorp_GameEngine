/** Suite pseudo-aléatoire de 0 à 1, reproductible : la même graine donne toujours la même suite. */
export function createRandom(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Mélange des entiers en une graine : une par cellule, par espèce, etc. */
export function hashSeed(...values: readonly number[]): number {
  let h = 0x811c9dc5;
  for (const value of values) {
    h = Math.imul(h ^ (value | 0), 0x01000193);
    h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
    h ^= h >>> 13;
  }
  return h | 0;
}

export type Noise = (x: number, z: number) => number;

const fade = (t: number) => t * t * (3 - 2 * t);

/** Bruit lisse de 0 à 1, une bosse par unité environ. */
export function createNoise(seed: number): Noise {
  const offset = Math.imul(seed | 0, 1442695041);
  const lattice = (x: number, z: number) => {
    let h = (Math.imul(x, 374761393) + Math.imul(z, 668265263) + offset) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  return (x, z) => {
    const [ix, iz] = [Math.floor(x), Math.floor(z)];
    const [fx, fz] = [fade(x - ix), fade(z - iz)];
    const near = lattice(ix, iz) * (1 - fx) + lattice(ix + 1, iz) * fx;
    const far = lattice(ix, iz + 1) * (1 - fx) + lattice(ix + 1, iz + 1) * fx;
    return near * (1 - fz) + far * fz;
  };
}
