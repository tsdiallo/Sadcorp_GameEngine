import {
  ACESFilmicToneMapping,
  RenderPipeline,
  type PerspectiveCamera,
  type Scene,
  type WebGPURenderer,
} from 'three/webgpu';
import { pass, screenUV, uniform } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import type { QualitySettings } from '../gpu/quality.ts';

export interface PostProcessSettings {
  readonly exposure: number;
  /** Halo des zones très lumineuses. 0,1 à 0,3 reste subtil. Ignoré au palier `low`. */
  readonly bloomStrength: number;
  readonly bloomRadius: number;
  /** Luminosité à partir de laquelle une zone diffuse un halo. */
  readonly bloomThreshold: number;
  /** Assombrissement des coins, de 0 à 1. Ignoré au palier `low`. */
  readonly vignette: number;
}

export const POST_PROCESS_DEFAULTS: PostProcessSettings = {
  exposure: 1,
  bloomStrength: 0.18,
  bloomRadius: 0.5,
  bloomThreshold: 1.2,
  vignette: 0.25,
};

/** Tone-mapping ACES à tous les paliers ; bloom et vignettage seulement si le GPU suit. */
export class PostProcess {
  readonly #renderer: WebGPURenderer;
  readonly #pipeline: RenderPipeline | null = null;
  readonly #bloom: ReturnType<typeof bloom> | null = null;
  readonly #vignette = uniform(0);
  #settings: PostProcessSettings = POST_PROCESS_DEFAULTS;

  /** @internal Utiliser `context.createPostProcess`. */
  constructor(
    renderer: WebGPURenderer,
    scene: Scene,
    camera: PerspectiveCamera,
    quality: QualitySettings,
    settings: Partial<PostProcessSettings>,
  ) {
    this.#renderer = renderer;
    renderer.toneMapping = ACESFilmicToneMapping;
    if (quality.bloom) {
      const color = pass(scene, camera, { samples: quality.antialias ? 4 : 0 }).getTextureNode();
      this.#bloom = bloom(color);
      const edge = screenUV.sub(0.5).length().mul(1.35);
      const shade = edge.mul(edge).mul(edge).mul(this.#vignette).oneMinus();
      this.#pipeline = new RenderPipeline(renderer, color.add(this.#bloom).mul(shade));
    }
    this.tune(settings);
  }

  tune(settings: Partial<PostProcessSettings>): void {
    this.#settings = { ...this.#settings, ...settings };
    const { exposure, bloomStrength, bloomRadius, bloomThreshold, vignette } = this.#settings;
    this.#renderer.toneMappingExposure = exposure;
    this.#vignette.value = vignette;
    if (!this.#bloom) return;
    this.#bloom.strength.value = bloomStrength;
    this.#bloom.radius.value = bloomRadius;
    this.#bloom.threshold.value = bloomThreshold;
  }

  /** @internal Retourne `false` si le moteur doit dessiner la scène directement. */
  render(): boolean {
    this.#pipeline?.render();
    return this.#pipeline !== null;
  }

  /** @internal */
  dispose(): void {
    this.#pipeline?.dispose();
    this.#bloom?.dispose();
  }
}
