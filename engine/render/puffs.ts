import { Color, DynamicDrawUsage, InstancedBufferAttribute, Sprite, SpriteNodeMaterial } from 'three/webgpu';
import { instancedDynamicBufferAttribute, smoothstep, uniform, uv, vec2 } from 'three/tsl';
import { keepScreenData } from './screen-data.ts';
import type { Point3 } from '../assets/collider.ts';

export interface PuffsOptions {
  /** Nombre maximal de bouffées visibles ; au-delà, la plus ancienne est recyclée. */
  readonly capacity: number;
  readonly color: string;
}

export interface Puff {
  readonly position: Point3;
  readonly velocity: Point3;
  /** Diamètre de départ, en mètres. La bouffée triple de taille au cours de sa vie. */
  readonly size: number;
  /** Durée de vie, en secondes. */
  readonly life: number;
  /** 0 à 1. */
  readonly opacity: number;
}

const DRAG = 1.8; // 1/s

/** Bouffées de poussière ou de fumée, purement visuelles : simulées au pas fixe, dessinées en un seul appel. */
export class Puffs {
  /** À ajouter à la scène. */
  readonly object: Sprite;
  readonly #color = uniform(new Color());
  readonly #puffs: { puff: Puff; age: number }[];
  readonly #places: InstancedBufferAttribute;
  readonly #alphas: InstancedBufferAttribute;
  #next = 0;

  constructor({ capacity, color }: PuffsOptions) {
    const zero = { x: 0, y: 0, z: 0 };
    const none: Puff = { position: zero, velocity: zero, size: 0, life: 1, opacity: 0 };
    this.#puffs = Array.from({ length: capacity }, () => ({ puff: none, age: Infinity }));
    this.#places = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
    this.#alphas = new InstancedBufferAttribute(new Float32Array(capacity), 1);
    this.#places.setUsage(DynamicDrawUsage);
    this.#alphas.setUsage(DynamicDrawUsage);

    const place = instancedDynamicBufferAttribute<'vec4'>(this.#places, 'vec4');
    const alpha = instancedDynamicBufferAttribute<'float'>(this.#alphas, 'float');
    const material = new SpriteNodeMaterial({ transparent: true, depthWrite: false });
    material.positionNode = place.xyz;
    material.scaleNode = vec2(place.w);
    material.colorNode = this.#color;
    // Bord et base fondus : aucune arête visible là où le disque coupe le sol.
    const base = smoothstep(0.12, 0.5, uv().y);
    material.opacityNode = alpha.mul(base).mul(smoothstep(0.5, 0.05, uv().sub(0.5).length()));
    keepScreenData(material);
    this.object = new Sprite(material);
    this.object.count = capacity;
    this.object.frustumCulled = false;
    this.color = color;
  }

  set color(value: string) {
    this.#color.value.set(value);
  }

  emit(puff: Puff): void {
    const { x, y, z } = puff.position;
    this.#puffs[this.#next] = { puff: { ...puff, position: { x, y, z } }, age: 0 };
    this.#next = (this.#next + 1) % this.#puffs.length;
  }

  /** À appeler une fois par pas de simulation. */
  update(dt: number): void {
    for (const puff of this.#puffs) puff.age += dt;
  }

  /** À appeler à chaque image, avec l'`alpha` du moteur. */
  render(alpha: number, dt = 1 / 60): void {
    this.#puffs.forEach(({ puff: { position, velocity, size, life, opacity }, age }, i) => {
      const at = age - (1 - alpha) * dt;
      const t = Math.min(1, Math.max(0, at / life));
      // Freinage de l'air intégré exactement : la position ne dépend pas du framerate.
      const travel = (1 - Math.exp(-DRAG * Math.max(0, Math.min(at, life)))) / DRAG;
      const diameter = size * (1 + 2 * Math.sqrt(t));
      this.#places.setXYZW(
        i,
        position.x + velocity.x * travel,
        position.y + velocity.y * travel + diameter * 0.35,
        position.z + velocity.z * travel,
        age < life ? diameter : 0,
      );
      this.#alphas.setX(i, age < life ? opacity * Math.min(1, t * 8) * (1 - t) ** 1.5 : 0);
    });
    this.#places.needsUpdate = this.#alphas.needsUpdate = true;
  }

  dispose(): void {
    this.object.removeFromParent();
    this.object.material.dispose();
  }
}
