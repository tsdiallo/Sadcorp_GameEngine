import type { GroundSample } from '../terrain/heightmap.ts';
import { createNoise, createRandom, hashSeed } from '../random.ts';

/** Où une espèce accepte de pousser. */
export interface Habitat {
  /** Pente acceptée, en degrés. */
  readonly slope: readonly [min: number, max: number];
  /** Altitude acceptée, en mètres. */
  readonly height: readonly [min: number, max: number];
  /** Distance minimale à l'axe du chemin, en mètres. */
  readonly clearance: number;
  /** 0 : répartition régulière ; 1 : en bosquets séparés par du vide. */
  readonly clump: number;
  /** Taille minimale et maximale par rapport au modèle. */
  readonly scale: readonly [min: number, max: number];
}

/** Zone interdite aux plantes. */
export interface Clearing {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
}

/** Zone où le semis suit sa propre densité. Son bord est fondu avec le reste. */
export interface SownZone {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  /** Remplace `CellRequest.tries` à l'intérieur. */
  readonly tries: number;
}

export interface PlantCell {
  readonly count: number;
  /** Matrices 4×4, prêtes à copier dans un `InstancedMesh`. */
  readonly matrices: Float32Array;
  /** Par plante : nuance de 0 à 1, puis rang de 0 (toujours visible) à 1 (visible de près seulement). */
  readonly traits: Float32Array;
  readonly minY: number;
  readonly maxY: number;
}

export interface CellRequest {
  readonly seed: number;
  /** Numéro de l'espèce : deux espèces ne tirent pas les mêmes positions. */
  readonly species: number;
  readonly column: number;
  readonly row: number;
  /** Côté de la cellule, en mètres. */
  readonly size: number;
  /** Nombre de positions tirées, avant rejet par l'habitat. */
  readonly tries: number;
  readonly habitat: Habitat;
  /** Demi-côté du terrain, en mètres : rien ne pousse au-delà. */
  readonly limit: number;
  readonly sample: (x: number, z: number) => GroundSample;
  readonly clearings: readonly Clearing[];
  /** La dernière de la liste gagne. */
  readonly zones?: readonly SownZone[];
}

const CLUMP_METERS = 24;
const ZONE_EDGE = 0.2; // part du rayon où une zone se fond dans le reste

/**
 * Plantes d'une cellule. Tout vient de la graine et du numéro de cellule, jamais de l'ordre de visite.
 * Augmenter `tries` ajoute des plantes sans déplacer les précédentes.
 */
export function growCell(request: CellRequest): PlantCell {
  const { seed, species, column, row, size, tries, habitat, limit, sample, clearings, zones = [] } = request;
  const random = createRandom(hashSeed(seed, species, column, row));
  const groves = createNoise(hashSeed(seed, species));
  const [left, top] = [column * size, row * size];
  const touches = ({ x, z, radius }: Clearing) =>
    x + radius > left && x - radius < left + size && z + radius > top && z - radius < top + size;
  const nearby = clearings.filter(touches);
  const nearbyZones = zones.filter(touches);
  /** Nombre d'essais accordés à un point : c'est lui qui fixe la densité à cet endroit. */
  const triesAt = (x: number, z: number) =>
    nearbyZones.reduce((allowed, zone) => {
      const inside = Math.min(1, Math.max(0, (1 - Math.hypot(x - zone.x, z - zone.z) / zone.radius) / ZONE_EDGE));
      return allowed + (zone.tries - allowed) * inside;
    }, tries);
  const matrices: number[] = [];
  const traits: number[] = [];
  let [minY, maxY] = [Infinity, -Infinity];
  const most = Math.max(tries, ...nearbyZones.map((zone) => zone.tries));
  for (let i = 0; i < most; i += 1) {
    // Toujours six tirages par essai, même rejeté : la suite reste alignée quand un réglage change.
    const [x, z] = [left + random() * size, top + random() * size];
    const [luck, turn, bulk, tint] = [random(), random() * Math.PI * 2, random(), random()];
    if (Math.abs(x) > limit || Math.abs(z) > limit) continue;
    const allowed = triesAt(x, z);
    if (i >= allowed) continue;
    const ground = sample(x, z);
    if (ground.path < habitat.clearance) continue;
    if (ground.slope < habitat.slope[0] || ground.slope > habitat.slope[1]) continue;
    if (ground.height < habitat.height[0] || ground.height > habitat.height[1]) continue;
    const grove = Math.min(1, Math.max(0, (groves(x / CLUMP_METERS, z / CLUMP_METERS) - 0.45) * 5));
    const fertile = Math.max(0, 1 - ground.rock * 1.6 - ground.earth * 1.2);
    if (luck >= fertile * (1 - habitat.clump * (1 - grove))) continue;
    if (nearby.some((clearing) => Math.hypot(x - clearing.x, z - clearing.z) < clearing.radius)) continue;

    const scale = habitat.scale[0] + (habitat.scale[1] - habitat.scale[0]) * bulk;
    const [sin, cos] = [Math.sin(turn) * scale, Math.cos(turn) * scale];
    // Enfoncée d'autant que le sol penche : aucun vide sous la base.
    const y = ground.height - 0.04 * scale * (1 + ground.slope / 10);
    matrices.push(cos, 0, -sin, 0, 0, scale, 0, 0, sin, 0, cos, 0, x, y, z, 1);
    traits.push(tint, Math.min(1, (i + 0.5) / allowed));
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  return { count: traits.length / 2, matrices: new Float32Array(matrices), traits: new Float32Array(traits), minY, maxY };
}
