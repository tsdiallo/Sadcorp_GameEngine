import { Vector3, type Node, type PerspectiveCamera, type TextureNode } from 'three/webgpu';
import {
  cross,
  float,
  Fn,
  fract,
  getScreenPosition,
  getViewPosition,
  If,
  interleavedGradientNoise,
  Loop,
  max,
  screenCoordinate,
  smoothstep,
  uniform,
  uv,
} from 'three/tsl';

const REACH = 0.4; // m : au-delà, les ombres portées prennent le relais
const THICKNESS = 0.35; // m : épaisseur prêtée à ce qui est visible, dont on ne connaît pas l'arrière
const FADE_START = 18; // m
const FADE_END = 40;
const GOLDEN = 0.618034;

/**
 * Ombres de contact : depuis chaque point éclairé, un court rayon vers le soleil cherche un obstacle dans la
 * profondeur de l'image. Rend l'interstice sous une roue ou une caisse, trop fin pour les ombres portées.
 *
 * Un obstacle doit dépasser du plan local de la surface : sous un soleil rasant, un sol plat ne se fait
 * donc jamais d'ombre à lui-même.
 */
export class ContactShadows {
  /** 0 en pleine lumière, 1 dans l'ombre d'un contact. */
  readonly node: Node<'float'>;
  readonly #sun = uniform(new Vector3(0, 1, 0));
  readonly #frame = uniform(0);

  constructor(depth: TextureNode, sunShare: Node<'float'>, camera: PerspectiveCamera, steps: number) {
    const projection = uniform(camera.projectionMatrix);
    const unprojection = uniform(camera.projectionMatrixInverse);
    const positionAt = (at: Node<'vec2'>) =>
      getViewPosition(at, depth.sample(at).r as unknown as Node<'float'>, unprojection) as unknown as Node<'vec3'>;

    this.node = Fn(() => {
      const start = positionAt(uv() as unknown as Node<'vec2'>).toVar();
      // Orientation réelle de la surface, sans le relief des textures. Dérivées : hors de toute condition.
      const plane = cross(start.dFdx(), start.dFdy()).normalize().toVar();
      plane.assign(plane.dot(start).greaterThan(0).select(plane.negate(), plane));
      const away = start.z.negate();
      const shadow = float(0).toVar();
      // Rien à retirer là où le soleil n'arrive pas : la plupart des pixels à l'ombre et tout le ciel.
      If(sunShare.greaterThan(0.03).and(away.lessThan(FADE_END)), () => {
        const jitter = fract(interleavedGradientNoise(screenCoordinate).add(this.#frame.mul(GOLDEN)));
        const margin = away.mul(0.002).add(0.012);
        const origin = start.add(plane.mul(margin)).toVar();
        Loop({ start: 0, end: steps, type: 'int', condition: '<' }, ({ i }) => {
          const along = float(i).add(jitter).div(steps).toVar();
          const point = origin.add(this.#sun.mul(along.mul(REACH))).toVar();
          const found = positionAt(getScreenPosition(point, projection) as unknown as Node<'vec2'>).toVar();
          const cover = found.z.sub(point.z);
          const rise = found.sub(start).dot(plane);
          const isHit = cover.greaterThan(0).and(cover.lessThan(THICKNESS)).and(rise.greaterThan(margin.mul(1.5)));
          shadow.assign(max(shadow, isHit.select(along.mul(along).oneMinus(), 0)));
        });
        shadow.mulAssign(smoothstep(FADE_START, FADE_END, away).oneMinus());
      });
      return shadow;
    })() as unknown as Node<'float'>;
  }

  /** `sun` : direction vers le soleil. À appeler avant chaque image, matrices de caméra à jour. */
  update(sun: Readonly<Vector3>, camera: PerspectiveCamera): void {
    this.#sun.value.copy(sun).transformDirection(camera.matrixWorldInverse);
    this.#frame.value = (this.#frame.value + 1) % 64;
  }
}
