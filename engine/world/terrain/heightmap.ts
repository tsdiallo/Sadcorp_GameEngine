import { createNoise } from '../random.ts';
import type { TerrainShape } from './geometry.ts';

/** Ce qui façonne le relief. Mêmes valeurs, même terrain, sur toutes les machines. */
export interface ReliefSettings {
  readonly seed: number;
  /** Côté du carré, en mètres. */
  readonly size: number;
  /** Nombre de mailles par côté. */
  readonly segments: number;
  /** Hauteur des collines, en mètres. */
  readonly amplitude: number;
  /** Largeur d'une colline, en mètres. */
  readonly scale: number;
  /** Pente maximale entre deux points voisins, en degrés. */
  readonly maxSlope: number;
  /** Pente où la roche remplace l'herbe, en degrés. */
  readonly rockSlope: number;
  /** Hauteur du bord relevé qui ferme l'horizon, en mètres. */
  readonly edgeHeight: number;
}

/** Chemin que le terrain doit laisser praticable : relief adouci, terre battue, pas de plantes. */
export interface TerrainPath {
  /** Distance à l'axe du chemin, en mètres. Le signe est ignoré. */
  readonly offset: (x: number, z: number) => number;
  readonly halfWidth: number;
}

export interface GroundSample {
  readonly height: number;
  /** En degrés. */
  readonly slope: number;
  /** Part de roche puis de terre, de 0 à 1. Le reste est de l'herbe. */
  readonly rock: number;
  readonly earth: number;
  /** Distance à l'axe du chemin, en mètres ; `Infinity` sans chemin. */
  readonly path: number;
}

const DEGREES = 180 / Math.PI;
const HILL_START = 3; // m après le bord du chemin où les collines commencent
const HILL_REACH = 40; // m après le bord du chemin où elles ont toute leur hauteur
const OFFSET_LIMIT = 1000; // m : borne enregistrable quand il n'y a pas de chemin

const smoothstep = (value: number, from: number, to: number) => {
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/**
 * Relief calculé une fois sur une grille. L'affichage, le collider et le placement des plantes lisent
 * tous cette grille : rien ne flotte ni ne s'enfonce.
 */
export class Heightmap implements TerrainShape {
  readonly size: number;
  readonly segments: number;
  readonly heights: Float32Array;
  /** Par sommet : roche, terre. */
  readonly cover: Float32Array;
  /** Par sommet : distance signée à l'axe du chemin. */
  readonly offsets: Float32Array;

  constructor(settings: ReliefSettings, path?: TerrainPath) {
    const { size, segments, seed, rockSlope } = settings;
    this.size = size;
    this.segments = segments;
    const side = segments + 1;
    this.heights = new Float32Array(side * side);
    this.cover = new Float32Array(side * side * 2);
    this.offsets = new Float32Array(side * side);

    const relief = createRelief(settings);
    this.#eachVertex((x, z, i) => {
      const offset = path?.offset(x, z) ?? OFFSET_LIMIT;
      this.offsets[i] = Math.max(-OFFSET_LIMIT, Math.min(OFFSET_LIMIT, offset));
      this.heights[i] = relief(x, z, Math.abs(offset) - (path?.halfWidth ?? 0));
    });
    this.#limitSlope(Math.tan(settings.maxSlope / DEGREES));

    const patches = createNoise(seed + 101);
    this.#eachVertex((x, z, i, row, column) => {
      const rock = smoothstep(this.#vertexSlope(row, column), rockSlope - 6, rockSlope + 6);
      const beaten = path ? 1 - smoothstep(Math.abs(this.offsets[i]!), path.halfWidth - 0.4, path.halfWidth + 1.6) : 0;
      const bare = 0.75 * smoothstep(patches(x / 19, z / 19), 0.66, 0.84);
      this.cover[i * 2] = rock * (1 - beaten);
      this.cover[i * 2 + 1] = Math.max(beaten, bare * (1 - rock));
    });
  }

  /** Hauteur du sol, exactement sur la facette affichée et percutée par la physique. */
  readonly height = (x: number, z: number): number => {
    return this.#facet(x, z).height;
  };

  sample(x: number, z: number): GroundSample {
    const cell = this.size / this.segments;
    const { height, riseX, riseZ, i, fu, fv } = this.#facet(x, z);
    const side = this.segments + 1;
    const blend = (read: (index: number) => number) =>
      (read(i) * (1 - fu) + read(i + 1) * fu) * (1 - fv) + (read(i + side) * (1 - fu) + read(i + side + 1) * fu) * fv;
    return {
      height,
      slope: Math.atan(Math.hypot(riseX, riseZ) / cell) * DEGREES,
      rock: blend((index) => this.cover[index * 2]!),
      earth: blend((index) => this.cover[index * 2 + 1]!),
      path: blend((index) => Math.abs(this.offsets[index]!)),
    };
  }

  /** Facette sous un point, avec le même découpage en triangles que `createTerrainGeometry`. */
  #facet(x: number, z: number) {
    const { size, segments, heights } = this;
    const at = (value: number) => {
      const u = Math.min(segments, Math.max(0, (value / size + 0.5) * segments));
      const index = Math.min(segments - 1, Math.floor(u));
      return [index, u - index] as const;
    };
    const [[column, fu], [row, fv]] = [at(x), at(z)];
    const side = segments + 1;
    const i = row * side + column;
    const [near, right, far, opposite] = [heights[i]!, heights[i + 1]!, heights[i + side]!, heights[i + side + 1]!];
    const isNear = fu + fv < 1;
    const [riseX, riseZ] = isNear ? [right - near, far - near] : [opposite - far, opposite - right];
    const origin = isNear ? near : right + far - opposite;
    return { height: origin + riseX * fu + riseZ * fv, riseX, riseZ, i, fu, fv };
  }

  #eachVertex(visit: (x: number, z: number, i: number, row: number, column: number) => void): void {
    const { size, segments } = this;
    for (let row = 0; row <= segments; row += 1) {
      for (let column = 0; column <= segments; column += 1) {
        visit((column / segments - 0.5) * size, (row / segments - 0.5) * size, row * (segments + 1) + column, row, column);
      }
    }
  }

  #vertexSlope(row: number, column: number): number {
    const { size, segments, heights } = this;
    const at = (r: number, c: number) => heights[r * (segments + 1) + c]!;
    const [left, right] = [Math.max(0, column - 1), Math.min(segments, column + 1)];
    const [top, bottom] = [Math.max(0, row - 1), Math.min(segments, row + 1)];
    const cell = size / segments;
    const x = (at(row, right) - at(row, left)) / ((right - left) * cell);
    const z = (at(bottom, column) - at(top, column)) / ((bottom - top) * cell);
    return Math.atan(Math.hypot(x, z)) * DEGREES;
  }

  /**
   * Rabote ce qui dépasse la pente permise. Un aller et un retour suffisent : chaque point retient la
   * hauteur du plus bas de ses voisins, plus la montée autorisée.
   */
  #limitSlope(rise: number): void {
    const { segments, heights } = this;
    const side = segments + 1;
    const straight = (this.size / segments) * rise;
    const diagonal = straight * Math.SQRT2;
    const relax = (row: number, column: number, direction: 1 | -1) => {
      const i = row * side + column;
      const check = (r: number, c: number, step: number) => {
        if (r < 0 || c < 0 || r > segments || c > segments) return;
        heights[i] = Math.min(heights[i]!, heights[r * side + c]! + step);
      };
      check(row, column - direction, straight);
      check(row - direction, column, straight);
      check(row - direction, column - 1, diagonal);
      check(row - direction, column + 1, diagonal);
    };
    for (let i = 0; i < side * side; i += 1) relax(Math.floor(i / side), i % side, 1);
    for (let i = side * side - 1; i >= 0; i -= 1) relax(Math.floor(i / side), i % side, -1);
  }
}

/** Hauteur brute, avant limitation de pente. `beside` : distance au bord du chemin, négative dessus. */
function createRelief({ seed, size, amplitude, scale, edgeHeight }: ReliefSettings) {
  const noise = createNoise(seed);
  const swellHeight = Math.min(2, amplitude * 0.2);
  const hills = (x: number, z: number) => {
    // Coordonnées tordues : les collines perdent l'alignement de la grille de bruit.
    const [u, v] = [x / scale + 0.9 * noise(x / scale / 1.7 + 9, z / scale / 1.7 + 4), z / scale + 0.9 * noise(x / scale / 1.7 + 31, z / scale / 1.7 + 17)];
    let [sum, weight] = [0, 0];
    for (let octave = 0; octave < 4; octave += 1) {
      const share = 0.45 ** octave;
      sum += share * noise(u * 2 ** octave + octave * 13, v * 2 ** octave + octave * 7);
      weight += share;
    }
    return smoothstep(sum / weight, 0.22, 0.82);
  };
  return (x: number, z: number, beside: number) => {
    const swell = swellHeight * noise(x / 48 + 3, z / 48 + 7);
    const bank = 0.35 * Math.exp(-(((beside - 1.8) / 1.1) ** 2));
    const hill = amplitude * hills(x, z) * smoothstep(beside, HILL_START, HILL_REACH);
    const edge = edgeHeight * smoothstep(Math.hypot(x, z) + 26 * noise(x / 40, z / 40), size * 0.307, size * 0.489);
    return swell + bank + hill + edge;
  };
}
