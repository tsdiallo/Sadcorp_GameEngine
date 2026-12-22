export interface Point3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/**
 * Volume simplifié, en mètres, dans le repère de l'asset (origine au centre de la base).
 * Simple donnée géométrique : aucune physique n'y est attachée.
 */
export type Collider =
  | { readonly shape: 'box'; readonly center: Point3; readonly size: Point3 }
  | {
      readonly shape: 'capsule';
      readonly center: Point3;
      readonly radius: number;
      /** Hauteur totale, demi-sphères comprises. */
      readonly height: number;
    };

export type ColliderKind = 'auto' | Collider['shape'];

const SLENDER_RATIO = 1.8;

/**
 * `auto` retient une capsule verticale pour un objet élancé ou un personnage debout,
 * une boîte sinon. Le rayon suit le plus petit côté : des bras écartés ne l'élargissent pas.
 */
export function createCollider(size: Point3, kind: ColliderKind = 'auto', hasSkeleton = false): Collider {
  const center = { x: 0, y: size.y / 2, z: 0 };
  const isSlender = size.y >= SLENDER_RATIO * Math.max(size.x, size.z);
  const isStandingCharacter = hasSkeleton && size.y >= Math.max(size.x, size.z);
  const shape = kind === 'auto' ? (isSlender || isStandingCharacter ? 'capsule' : 'box') : kind;

  if (shape === 'box') return { shape, center, size: { x: size.x, y: size.y, z: size.z } };
  return { shape, center, radius: Math.min(size.x, size.z, size.y) / 2, height: size.y };
}
