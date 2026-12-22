import {
  BackSide,
  Color,
  CubeCamera,
  CubeRenderTarget,
  HalfFloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  MeshBasicNodeMaterial,
  PMREMGenerator,
  Scene,
  SphereGeometry,
  Vector3,
  type WebGPURenderer,
} from 'three/webgpu';
import {
  cameraPosition,
  cubeTexture,
  dot,
  float,
  fog,
  luminance,
  max,
  min,
  mix,
  normalize,
  normalWorldGeometry,
  positionWorld,
  smoothstep,
  uniform,
  vec3,
} from 'three/tsl';
import { SunLight } from 'three/addons/lights/SunLight.js';
import { SunLightNode } from 'three/addons/lights/SunLightNode.js';
import { sky } from 'three/addons/objects/SkyMesh.js';
import type { QualitySettings } from '../gpu/quality.ts';

export interface AtmosphereSettings {
  /** Hauteur du soleil au-dessus de l'horizon, en degrés. Moins de 15 : lumière rasante. */
  readonly sunElevation: number;
  /** Direction du soleil, en degrés : 0 = +Z, 90 = +X. */
  readonly sunAzimuth: number;
  readonly sunColor: string;
  readonly sunIntensity: number;
  /** Luminosité du ciel visible et de la brume. */
  readonly skyIntensity: number;
  /** Lumière d'ambiance et reflets calculés depuis le ciel. Débouche les ombres. */
  readonly environmentIntensity: number;
  /** Poussière dans l'air : halo plus large et plus chaud autour du soleil. */
  readonly dust: number;
  /** Distance, en mètres, où la brume masque environ 63 % du décor. */
  readonly visibility: number;
  /** Couleur moyenne du sol : il renvoie sa teinte dans les ombres. */
  readonly groundColor: string;
}

export const ATMOSPHERE_LOW_SUN: AtmosphereSettings = {
  sunElevation: 10,
  sunAzimuth: 110,
  sunColor: '#ffb673',
  sunIntensity: 5,
  skyIntensity: 1,
  environmentIntensity: 1,
  dust: 1,
  visibility: 220,
  groundColor: '#9a6a45',
};

const CUBE_SIZE = 512;
const SUN_RADIUS = 0.018; // rad : deux fois le vrai soleil, plus lisible à l'écran
const SUN_DISC = 40;

let sunRegistered = false;

/**
 * Ciel physique, soleil à ombres en cascade, reflets et brume, tous issus d'une même source.
 * Le ciel n'est calculé qu'au changement de réglage, puis relu dans une texture : son coût par image
 * est négligeable, et la brume se fond exactement dans l'horizon.
 */
export class Atmosphere {
  readonly sun: SunLight;
  readonly #renderer: WebGPURenderer;
  readonly #scene: Scene;
  readonly #skyScene = new Scene();
  readonly #sky = sky(normalize(positionWorld));
  readonly #cube = new CubeRenderTarget(CUBE_SIZE, {
    type: HalfFloatType,
    generateMipmaps: true,
    minFilter: LinearMipmapLinearFilter,
    magFilter: LinearFilter,
  });
  readonly #cubeCamera = new CubeCamera(0.1, 10, this.#cube);
  readonly #pmrem: PMREMGenerator;
  #environment: ReturnType<PMREMGenerator['fromCubemap']> | null = null;
  readonly #ground = uniform(new Color());
  readonly #sunDirection = uniform(new Vector3(0, 1, 0));
  readonly #sunColor = uniform(new Color());
  readonly #skyIntensity = uniform(1);
  readonly #visibility = uniform(200);
  #settings: AtmosphereSettings;

  /** @internal Utiliser `context.createAtmosphere`. */
  constructor(renderer: WebGPURenderer, scene: Scene, quality: QualitySettings, settings: Partial<AtmosphereSettings>) {
    this.#renderer = renderer;
    this.#scene = scene;
    this.#pmrem = new PMREMGenerator(renderer);

    if (!sunRegistered) {
      SunLight.registerNode(SunLightNode);
      sunRegistered = true;
    }
    this.sun = new SunLight();
    if (quality.shadowMapSize > 0) {
      const { shadow } = this.sun;
      this.sun.castShadow = true;
      shadow.mapSize.setScalar(quality.shadowMapSize);
      shadow.camera.far = quality.shadowDistance;
      // Lumière rasante : un décalage le long de la normale évite les rayures sans décoller les ombres.
      shadow.normalBias = 0.06;
      shadow.bias = -0.0004;
      shadow.radius = quality.softShadows ? 2.5 : 1;
    }
    scene.add(this.sun);

    this.#sky.showSunDisc.value = 0; // Dessiné à part, sinon il éblouirait les reflets.
    this.#sky.cloudCoverage.value = 0.35;
    this.#sky.cloudDensity.value = 0.35;
    const direction = normalize(positionWorld);
    const raw = min(this.#sky.rgb, vec3(24));
    // Autour du soleil, le calcul physique dépasse vite ce qu'un écran affiche et vire au blanc :
    // on comprime la luminosité et on rend à cette zone la couleur du soleil.
    const soft = raw.div(luminance(raw).mul(0.35).add(1));
    const towardsSun = max(dot(direction, this.#sunDirection), 0);
    const nearHorizon = max(direction.y, 0).mul(-5).exp();
    const warmth = min(towardsSun.pow(6).mul(0.75).add(towardsSun.mul(0.25)).mul(nearHorizon.mul(0.6).add(0.4)), 1);
    const colored = soft.mul(mix(vec3(1), this.#sunColor.mul(1.25), warmth));
    const material = new MeshBasicNodeMaterial({ side: BackSide, fog: false, toneMapped: false });
    material.colorNode = mix(colored, this.#ground, smoothstep(0.0, -0.05, direction.y));
    this.#skyScene.add(new Mesh(new SphereGeometry(5, 64, 32), material));

    const towards = normalWorldGeometry;
    const disc = smoothstep(Math.cos(SUN_RADIUS), Math.cos(SUN_RADIUS * 0.8), dot(towards, this.#sunDirection));
    scene.backgroundNode = this.#skyAt(towards, 0.004, 0).add(this.#sunColor.mul(disc.mul(SUN_DISC)));

    const view = positionWorld.sub(cameraPosition);
    const distance = view.length().div(this.#visibility);
    const haze = distance.mul(distance).negate().exp().oneMinus();
    scene.fogNode = fog(this.#skyAt(normalize(view), 0.05, 4), haze);

    this.#settings = { ...ATMOSPHERE_LOW_SUN, ...settings };
    this.#apply(true);
  }

  /** Direction du soleil, vecteur unitaire qui pointe vers lui. */
  get sunDirection(): Readonly<Vector3> {
    return this.#sunDirection.value;
  }

  tune(settings: Partial<AtmosphereSettings>): void {
    const before = this.#settings;
    this.#settings = { ...before, ...settings };
    const { sunElevation, sunAzimuth, sunColor, dust, groundColor } = this.#settings;
    this.#apply(
      sunElevation !== before.sunElevation ||
        sunAzimuth !== before.sunAzimuth ||
        dust !== before.dust ||
        sunColor !== before.sunColor ||
        groundColor !== before.groundColor,
    );
  }

  /** @internal */
  dispose(): void {
    this.#cube.dispose();
    this.#environment?.dispose();
    this.#pmrem.dispose();
    this.sun.dispose();
  }

  /** Couleur du ciel dans une direction, jamais plus bas que `floor` : sous l'horizon, c'est la brume. */
  #skyAt(direction: typeof normalWorldGeometry, floor: number, blur: number) {
    const lifted = normalize(vec3(direction.x, max(direction.y, float(floor)), direction.z));
    return cubeTexture(this.#cube.texture, lifted).level(float(blur)).rgb.mul(this.#skyIntensity);
  }

  #apply(redraw: boolean): void {
    const settings = this.#settings;
    const elevation = (settings.sunElevation * Math.PI) / 180;
    const azimuth = (settings.sunAzimuth * Math.PI) / 180;
    this.#sunDirection.value.set(
      Math.sin(azimuth) * Math.cos(elevation),
      Math.sin(elevation),
      Math.cos(azimuth) * Math.cos(elevation),
    );
    this.sun.position.copy(this.#sunDirection.value);
    this.sun.color.set(settings.sunColor);
    this.sun.intensity = settings.sunIntensity;
    this.#sunColor.value.set(settings.sunColor);
    this.#skyIntensity.value = settings.skyIntensity;
    this.#visibility.value = settings.visibility;
    this.#scene.environmentIntensity = settings.environmentIntensity;
    if (!redraw) return;

    this.#ground.value.set(settings.groundColor).multiplyScalar(0.55);
    this.#sky.sunPosition.value.copy(this.#sunDirection.value);
    this.#sky.rayleigh.value = 1.6;
    this.#sky.mieCoefficient.value = 0.005 * settings.dust;
    this.#sky.mieDirectionalG.value = 0.8;
    this.#cubeCamera.update(this.#renderer, this.#skyScene);
    this.#environment = this.#pmrem.fromCubemap(this.#cube.texture, this.#environment);
    this.#scene.environment = this.#environment.texture;
  }
}
