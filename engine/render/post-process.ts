import {
  ACESFilmicToneMapping,
  AgXToneMapping,
  NeutralToneMapping,
  RenderPipeline,
  type Node,
  type PerspectiveCamera,
  type Scene,
  type TextureNode,
  type ToneMapping,
  type Vector3,
  type WebGPURenderer,
} from 'three/webgpu';
import {
  float,
  Fn,
  getViewPosition,
  interleavedGradientNoise,
  Loop,
  luminance,
  max,
  min,
  mix,
  pass,
  pmremTexture,
  reflect,
  renderOutput,
  rtt,
  sample,
  screenCoordinate,
  screenSize,
  screenUV,
  time,
  uniform,
  unpackRGBToNormal,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import type { QualitySettings } from '../gpu/quality.ts';
import { ContactShadows } from './contact-shadows.ts';
import { cameraMotion, createScreenData } from './screen-data.ts';

export type ToneMappingName = 'aces' | 'agx' | 'neutral';

/** Tout sauf `exposure` et `toneMapping` est ignoré au palier `low`, qui dessine sans post-traitement. */
export interface PostProcessSettings {
  readonly exposure: number;
  /** Rendu des hautes lumières : `aces` contrasté et chaud, `agx` doux, `neutral` fidèle aux teintes. */
  readonly toneMapping: ToneMappingName;
  /** 1 = inchangé. */
  readonly contrast: number;
  /** 1 = inchangée, 0 = noir et blanc. */
  readonly saturation: number;
  /** Halo des zones très lumineuses. 0,1 à 0,3 reste subtil. */
  readonly bloomStrength: number;
  readonly bloomRadius: number;
  /** Luminosité à partir de laquelle une zone diffuse un halo. */
  readonly bloomThreshold: number;
  /** Assombrissement des creux et des contacts, de 0 à 1. N'affecte que la lumière ambiante. */
  readonly ambientOcclusion: number;
  /** Ombres fines au ras des objets, que les ombres portées manquent, de 0 à 1. N'affecte que le soleil. */
  readonly contactShadows: number;
  /** Reflets de la scène sur les surfaces lisses, de 0 à 1. Palier `high` seulement. */
  readonly reflections: number;
  /** Ouverture de l'obturateur, en part d'une image à 60 Hz. 0,5 = le 180° du cinéma ; 0 = aucun flou. */
  readonly motionBlur: number;
  /** Netteté rendue après l'anticrénelage temporel, de 0 à 1. */
  readonly sharpness: number;
  /** Assombrissement des coins, de 0 à 1. */
  readonly vignette: number;
  /** Grain de pellicule, de 0 à 1. Casse aussi les bandes dans le ciel. */
  readonly grain: number;
}

export const POST_PROCESS_DEFAULTS: PostProcessSettings = {
  exposure: 1,
  toneMapping: 'aces',
  contrast: 1.04,
  saturation: 1.05,
  bloomStrength: 0.18,
  bloomRadius: 0.5,
  bloomThreshold: 1.2,
  ambientOcclusion: 1,
  contactShadows: 0.85,
  reflections: 1,
  motionBlur: 0.5,
  sharpness: 0.25,
  vignette: 0.25,
  grain: 0.25,
};

const TONE_MAPPINGS: Readonly<Record<ToneMappingName, ToneMapping>> = {
  aces: ACESFilmicToneMapping,
  agx: AgXToneMapping,
  neutral: NeutralToneMapping,
};
const MAX_BLUR = 0.04; // part de l'image : au-delà, les échantillons se voient
const GLOSSY = 0.4; // rugosité au-delà de laquelle un reflet n'a plus de forme

type Color3 = Node<'vec3'>;
type Color4 = Node<'vec4'>;
type Float = Node<'float'>;
type Vec2 = Node<'vec2'>;

/** @internal */
export interface PostProcessInputs {
  readonly renderer: WebGPURenderer;
  readonly scene: Scene;
  readonly camera: PerspectiveCamera;
  readonly quality: QualitySettings;
  readonly sunDirection: () => Readonly<Vector3> | null;
  /** Flou de mouvement refusé : l'utilisateur a demandé moins d'animations. */
  readonly reducedMotion: boolean;
}

/**
 * Chaîne d'image, dans l'ordre : scène et ses données d'écran → occlusion, ombres de contact et reflets,
 * chacun appliqué à la seule lumière qui le concerne → anticrénelage temporel → halo, flou de mouvement,
 * netteté, rendu cinéma et étalonnage dans une seule passe finale.
 * Un effet refusé par le palier n'est pas construit : il ne coûte rien.
 */
export class PostProcess {
  readonly #inputs: PostProcessInputs;
  readonly #uniforms = {
    contrast: uniform(1),
    saturation: uniform(1),
    occlusion: uniform(1),
    contact: uniform(1),
    reflections: uniform(1),
    shutter: uniform(0),
    sharpness: uniform(0),
    vignette: uniform(0),
    grain: uniform(0),
  };
  readonly #disposables: { dispose(): void }[] = [];
  #pipeline: RenderPipeline | null = null;
  #contacts: ContactShadows | null = null;
  #bloom: ReturnType<typeof bloom> | null = null;
  #settings: PostProcessSettings;
  #lastMs: number | null = null;

  /** @internal Utiliser `context.createPostProcess`. */
  constructor(inputs: PostProcessInputs, settings: Partial<PostProcessSettings>) {
    this.#inputs = inputs;
    this.#settings = { ...POST_PROCESS_DEFAULTS, ...settings };
    if (inputs.quality.postProcess) this.#pipeline = this.#build();
    this.tune({});
  }

  tune(settings: Partial<PostProcessSettings>): void {
    this.#settings = { ...this.#settings, ...settings };
    const next = this.#settings;
    const { renderer } = this.#inputs;
    renderer.toneMapping = TONE_MAPPINGS[next.toneMapping];
    renderer.toneMappingExposure = next.exposure;
    const { contrast, saturation, occlusion, contact, reflections, sharpness, vignette, grain } = this.#uniforms;
    contrast.value = next.contrast;
    saturation.value = next.saturation;
    occlusion.value = next.ambientOcclusion;
    contact.value = next.contactShadows;
    reflections.value = next.reflections;
    sharpness.value = next.sharpness;
    vignette.value = next.vignette;
    grain.value = next.grain;
    if (!this.#bloom) return;
    this.#bloom.strength.value = next.bloomStrength;
    this.#bloom.radius.value = next.bloomRadius;
    this.#bloom.threshold.value = next.bloomThreshold;
  }

  /** @internal Retourne `false` si le moteur doit dessiner la scène directement. */
  render(nowMs: number): boolean {
    if (!this.#pipeline) return false;
    const { camera, sunDirection, reducedMotion } = this.#inputs;
    camera.updateMatrixWorld();
    cameraMotion.update(camera);
    const sun = sunDirection();
    if (sun) this.#contacts?.update(sun, camera);
    // La durée du flou est celle d'un obturateur réel : elle ne grandit pas quand le framerate chute.
    const frameMs = Math.max(1, nowMs - (this.#lastMs ?? nowMs - 1000 / 60));
    this.#lastMs = nowMs;
    this.#uniforms.shutter.value = reducedMotion ? 0 : this.#settings.motionBlur * Math.min(1, 1000 / 60 / frameMs);
    this.#pipeline.render();
    return true;
  }

  /** @internal */
  dispose(): void {
    this.#pipeline?.dispose();
    for (const item of this.#disposables) item.dispose();
    cameraMotion.reset();
  }

  #build(): RenderPipeline {
    const { renderer, scene, camera, quality, sunDirection, reducedMotion } = this.#inputs;
    const { occlusion, contact, reflections } = this.#uniforms;
    const scenePass = pass(scene, camera, { samples: 0 });
    scenePass.setMRT(createScreenData());
    const color = scenePass.getTextureNode('output');
    const depth = scenePass.getTextureNode('depth');
    const surface = scenePass.getTextureNode('surface');
    const motion = scenePass.getTextureNode('motion');
    const normal = sample((at: Vec2) => unpackRGBToNormal(surface.sample(at).rgb).normalize()) as unknown as Color3;
    this.#disposables.push(scenePass);

    let lit = color.rgb as unknown as Color3;
    const sunShare = surface.a.toVar();
    if (quality.occlusionSamples > 0) {
      const occluded = ao(depth, normal, camera);
      occluded.resolutionScale = 0.5;
      occluded.radius.value = 0.9;
      occluded.samples.value = quality.occlusionSamples;
      occluded.useTemporalFiltering = true;
      this.#disposables.push(occluded);
      const open = mix(float(1), occluded.getTextureNode().r, occlusion);
      lit = lit.mul(mix(open, float(1), sunShare)) as unknown as Color3;
    }
    if (quality.contactShadowSteps > 0 && sunDirection()) {
      this.#contacts = new ContactShadows(depth, sunShare as unknown as Float, camera, quality.contactShadowSteps);
      const hidden = this.#contacts.node.mul(contact);
      lit = lit.mul(sunShare.mul(hidden).oneMinus()) as unknown as Color3;
    }
    if (quality.screenReflections) lit = lit.add(this.#reflect(color, depth, normal, motion).mul(reflections)) as unknown as Color3;

    const composed = rtt(vec4(lit, 1));
    const steady = traa(composed, depth, motion, camera);
    this.#disposables.push(composed, steady);
    const image = (steady as unknown as { getTextureNode(): unknown }).getTextureNode() as TextureNode & Color4;
    this.#bloom = bloom(image as unknown as Color4);
    this.#disposables.push(this.#bloom);

    const samples = reducedMotion ? 0 : quality.motionBlurSamples;
    const pipeline = new RenderPipeline(renderer, this.#finish(image, motion, samples));
    pipeline.outputColorTransform = false; // `#finish` s'en charge, pour étalonner après le rendu cinéma.
    return pipeline;
  }

  /** Remplace le reflet du ciel par celui de la scène, là où un rayon touche un objet visible. */
  #reflect(color: TextureNode, depth: TextureNode, normal: Color3, motion: TextureNode): Color3 {
    const { scene, camera } = this.#inputs;
    const roughness = motion.a as unknown as Float;
    const isGlossy = roughness.lessThan(GLOSSY).and(motion.b.greaterThan(0.001)).select(float(1), float(0));
    const traced = ssr(color as unknown as Color4, depth as unknown as Color4, normal, {
      camera,
      metalnessNode: isGlossy as unknown as Float, // Seules les surfaces lisses lancent un rayon.
      roughnessNode: roughness,
    });
    traced.resolutionScale = 0.5;
    traced.maxDistance.value = 14;
    traced.thickness.value = 0.25;
    traced.quality.value = 0.5;
    this.#disposables.push(traced);

    const seen = (traced as unknown as { _blurredTextureNode: Color4 | null })._blurredTextureNode ?? (traced.getTextureNode() as unknown as Color4);
    const view = getViewPosition(uv(), depth.r, uniform(camera.projectionMatrixInverse)).normalize() as unknown as Color3;
    const mirrored = reflect(view, normal) as unknown as Color3;
    const grazing = max(view.negate().dot(normal), 0).oneMinus().pow(5);
    const fresnel = motion.b.add(motion.b.oneMinus().mul(grazing)).mul(roughness.div(GLOSSY).oneMinus().saturate());
    const sky = scene.environment
      ? pmremTexture(scene.environment, uniform(camera.matrixWorld).transformDirection(mirrored), roughness)
          .rgb.mul(uniform(0).onRenderUpdate(() => scene.environmentIntensity))
      : vec3(0);
    return seen.rgb.sub(sky.mul(seen.a)).mul(fresnel).mul(isGlossy) as unknown as Color3;
  }

  /** Passe finale : flou de mouvement et netteté, halo, rendu cinéma, étalonnage, vignettage et grain. */
  #finish(image: TextureNode & Color4, motion: TextureNode, samples: number): Color4 {
    const { contrast, saturation, shutter, sharpness, vignette, grain } = this.#uniforms;
    const texel = screenSize.reciprocal();
    const at = screenUV;
    const read = (point: Vec2) => image.sample(point).rgb as unknown as Color3;

    const sharp = Fn(() => {
      const center = read(at as unknown as Vec2).toVar();
      const [left, right, up, down] = ([[-1, 0], [1, 0], [0, -1], [0, 1]] as const).map(([x, y]) =>
        read(at.add(texel.mul(vec2(x, y))) as unknown as Vec2).toVar(),
      ) as unknown as [Color3, Color3, Color3, Color3];
      const [low, high] = [min(center, left, right, up, down), max(center, left, right, up, down)];
      // Bornée par les voisins : ni liseré blanc, ni point brillant.
      const crisp = center.add(center.mul(4).sub(left).sub(right).sub(up).sub(down).mul(sharpness.mul(0.5)));
      return crisp.clamp(low, high);
    })() as unknown as Color3;

    const blurred = Fn(() => {
      const start = sharp.toVar();
      const travel = motion.sample(at).xy.mul(vec2(0.5, -0.5)).mul(shutter).toVar();
      const length = travel.length().toVar();
      travel.mulAssign(min(length, MAX_BLUR).div(max(length, 1e-6)));
      length.assign(min(length, MAX_BLUR));
      const sum = start.toVar();
      const weight = float(1).toVar();
      const jitter = interleavedGradientNoise(screenCoordinate).sub(0.5);
      Loop({ start: 0, end: samples, type: 'int', condition: '<' }, ({ i }) => {
        const step = float(i).add(0.5).add(jitter).div(samples).sub(0.5);
        const point = at.add(travel.mul(step));
        // Un objet immobile à l'écran, comme la voiture suivie, ne bave pas sur le décor qui défile.
        const speed = motion.sample(point).xy.mul(vec2(0.5, -0.5)).mul(shutter).length();
        const share = speed.div(length.mul(step.abs()).add(1e-5)).saturate();
        sum.addAssign(image.sample(point).rgb.mul(share));
        weight.addAssign(share);
      });
      return sum.div(weight);
    });

    const scenic = (samples > 0 ? blurred() : sharp) as unknown as Color3;
    const edge = screenUV.sub(0.5).length().mul(1.35);
    const shade = edge.mul(edge).mul(edge).mul(vignette).oneMinus();
    const exposed = scenic.add(this.#bloom!.rgb).mul(shade);
    // Rendu cinéma et espace de couleur de l'écran, lus sur le renderer.
    const shown = renderOutput(vec4(exposed, 1)).rgb.toVar();
    const graded = mix(vec3(luminance(shown)), shown, saturation).sub(0.46).mul(contrast).add(0.46);
    const noise = interleavedGradientNoise(screenCoordinate.add(time.mul(60).floor().mod(64).mul(5.588238))).sub(0.5);
    const grainy = graded.add(noise.mul(grain.mul(0.045).add(1 / 255)));
    return vec4(grainy.saturate(), 1) as unknown as Color4;
  }
}
