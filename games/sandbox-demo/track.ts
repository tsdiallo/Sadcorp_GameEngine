import { THREE, type TerrainPath } from '@engine';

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

/** Le terrain s'adoucit le long de la piste, quelle que soit la graine. */
export const TRACK_PATH: TerrainPath = { offset: trackOffset, halfWidth: TRACK_HALF_WIDTH };
