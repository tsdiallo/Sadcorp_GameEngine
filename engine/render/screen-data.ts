import {
  BlendMode,
  MaterialBlending,
  Matrix4,
  type Material,
  type MRTNode,
  type Node,
  type NodeBuilder,
  type NodeMaterial,
  type PerspectiveCamera,
} from 'three/webgpu';
import {
  clearcoat,
  clearcoatRoughness,
  diffuseColor,
  Fn,
  luminance,
  max,
  mix,
  mrt,
  normalView,
  output,
  packNormalToRGB,
  positionWorld,
  roughness,
  specularColor,
  uniform,
  vec4,
  velocity,
} from 'three/tsl';
import { sunRadiance } from './sun-light.ts';

/** Caméra de l'image en cours et de la précédente, sans le décalage de l'anticrénelage temporel. */
class CameraMotion {
  readonly #current = uniform(new Matrix4());
  readonly #previous = uniform(new Matrix4());
  #hasHistory = false;

  /** À appeler une fois par image, caméra en place. */
  update(camera: PerspectiveCamera): void {
    this.#previous.value.copy(this.#current.value);
    this.#current.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    if (!this.#hasHistory) this.#previous.value.copy(this.#current.value);
    this.#hasHistory = true;
  }

  reset(): void {
    this.#hasHistory = false;
  }

  /** Déplacement à l'écran d'un point fixe du monde. */
  get ofStaticPoint(): Node<'vec2'> {
    const [now, before] = [this.#current, this.#previous].map((matrix) => matrix.mul(vec4(positionWorld, 1))) as [
      Node<'vec4'>,
      Node<'vec4'>,
    ];
    return now.xy.div(now.w).sub(before.xy.div(before.w)) as unknown as Node<'vec2'>;
  }
}

export const cameraMotion = new CameraMotion();

/**
 * Vecteur de mouvement du pixel. Les instances sont fixes dans le monde : seule la caméra les déplace, ce qui
 * évite de renvoyer au GPU leurs matrices de l'image précédente. Un matériau sans node n'est rafraîchi par
 * Three.js que lorsqu'il bouge ; sa vélocité resterait bloquée à l'arrêt, d'où le même traitement.
 */
const motion = Fn((_: unknown, builder: NodeBuilder) => {
  const { object, material } = builder as unknown as { object: { isInstancedMesh?: boolean; isSprite?: boolean }; material: Material };
  const hasNode = Object.values(material).some((value) => (value as { isNode?: boolean } | null)?.isNode === true);
  if (object.isInstancedMesh || object.isSprite || !hasNode) return cameraMotion.ofStaticPoint;
  return velocity as unknown as Node<'vec2'>;
}) as unknown as (_?: unknown) => Node<'vec2'>;

/**
 * Données écrites à côté de l'image, en une seule passe :
 * - `surface` : normale (rgb) et part du soleil dans la couleur (a) ;
 * - `motion` : déplacement à l'écran (rg), reflet de face (b) et rugosité (a).
 */
export function createScreenData(): MRTNode {
  const lit = sunRadiance.mul(luminance(diffuseColor.rgb)).div(max(luminance(output.rgb), 1e-4)).saturate();
  // Le vernis se voit avant la matière qu'il recouvre.
  const reflectance = max(luminance(specularColor), clearcoat.mul(0.04));
  const data = mrt({
    output,
    surface: vec4(packNormalToRGB(normalView) as unknown as Node<'vec3'>, lit),
    motion: vec4(motion(), reflectance, mix(roughness, clearcoatRoughness, clearcoat)),
  });
  const blending = new BlendMode(MaterialBlending);
  return data.setBlendMode('surface', blending).setBlendMode('motion', blending);
}

/** Un voile transparent (poussière, ombre peinte) laisse intactes les données de ce qu'il recouvre. */
export function keepScreenData(material: NodeMaterial): void {
  material.mrtNode = mrt({ surface: vec4(0), motion: vec4(0) });
}
