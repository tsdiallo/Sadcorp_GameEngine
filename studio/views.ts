export type ViewId = 'front' | 'back' | 'left' | 'right' | 'three-quarter' | 'top';

export interface View {
  readonly label: string;
  /** Rotation du plateau, en degrés. */
  readonly yaw: number;
  /** Hauteur de la caméra, en degrés. */
  readonly pitch: number;
}

/**
 * Convention glTF : la face avant regarde vers +Z, le côté gauche de l'objet est donc en +X.
 * C'est le plateau qui tourne : chaque face reçoit le même éclairage face à la caméra.
 */
export const VIEWS: Readonly<Record<ViewId, View>> = {
  front: { label: 'Face', yaw: 0, pitch: 6 },
  back: { label: 'Dos', yaw: 180, pitch: 6 },
  left: { label: 'Gauche', yaw: -90, pitch: 6 },
  right: { label: 'Droite', yaw: 90, pitch: 6 },
  'three-quarter': { label: '3/4 haut', yaw: -38, pitch: 32 },
  // Pas exactement 90° : à la verticale, l'orientation de la caméra serait indéterminée.
  top: { label: 'Dessus', yaw: 0, pitch: 89.9 },
};
