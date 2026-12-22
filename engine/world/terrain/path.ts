import { CatmullRomCurve3, Vector3 } from 'three';
import type { TerrainPath } from './heightmap.ts';

export interface PathOptions {
  /** Points de passage, en mètres, reliés par une courbe lisse. */
  readonly points: readonly (readonly [x: number, z: number])[];
  readonly halfWidth: number;
  /** `true` : circuit ; `false` : route avec un début et une fin. */
  readonly closed: boolean;
}

export interface PathPoint {
  readonly x: number;
  readonly z: number;
  /** Direction du chemin, en radians : 0 = +Z, π/2 = +X. */
  readonly heading: number;
}

/** Chemin tracé par des points. À donner à `createTerrain`, puis à lire pour poser le décor le long. */
export interface Path extends TerrainPath {
  /** Écart signé à l'axe, en mètres. */
  readonly offset: (x: number, z: number) => number;
  readonly length: number;
  readonly closed: boolean;
  /** Point du chemin, `at` de 0 à 1, décalé de `side` mètres. Un circuit reboucle, une route s'arrête. */
  point(at: number, side?: number): PathPoint;
}

const MIN_SAMPLES = 480;
const COARSE = 8; // échantillons sautés lors de la première recherche

export function createPath({ points, halfWidth, closed }: PathOptions): Path {
  const curve = new CatmullRomCurve3(points.map(([x, z]) => new Vector3(x, 0, z)), closed, 'centripetal');
  const length = curve.getLength();
  const count = Math.max(MIN_SAMPLES, Math.ceil(length));
  // Un circuit reboucle sur son premier point : le dernier ferait doublon.
  const samples = curve.getSpacedPoints(count).slice(0, closed ? count : count + 1);
  const last = samples.length - 1;
  const wrap = (i: number) => (closed ? (i + samples.length) % samples.length : Math.min(last, Math.max(0, i)));

  const offset = (x: number, z: number): number => {
    const distance = (i: number) => Math.hypot(samples[i]!.x - x, samples[i]!.z - z);
    let best = 0;
    for (let i = 0; i <= last; i += COARSE) if (distance(i) < distance(best)) best = i;
    const center = best;
    for (let k = -COARSE; k <= COARSE; k += 1) {
      const i = wrap(center + k);
      if (distance(i) < distance(best)) best = i;
    }
    const [from, to] = [samples[wrap(best - 1)]!, samples[wrap(best + 1)]!];
    const { x: px, z: pz } = samples[best]!;
    const side = ((to.x - from.x) * (z - pz) - (to.z - from.z) * (x - px)) / Math.hypot(to.x - from.x, to.z - from.z);
    const reach = distance(best);
    // Au bout d'une route, l'écart latéral est nul alors que le chemin est loin derrière.
    const isBeyondEnd = !closed && (best === 0 || best === last);
    return Math.abs(side) < 0.001 ? reach : Math.sign(side) * Math.max(Math.abs(side), reach > 6 || isBeyondEnd ? reach : 0);
  };

  return {
    offset,
    halfWidth,
    length,
    closed,
    point(at, side = 0) {
      const t = closed ? ((at % 1) + 1) % 1 : Math.min(1, Math.max(0, at));
      const { x, z } = curve.getPointAt(t);
      const tangent = curve.getTangentAt(t);
      return { x: x - tangent.z * side, z: z + tangent.x * side, heading: Math.atan2(tangent.x, tangent.z) };
    },
  };
}
