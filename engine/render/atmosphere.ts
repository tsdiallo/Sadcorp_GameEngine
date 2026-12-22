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
  type Node,
  type WebGPURenderer,
} from 'three/webgpu';
import {
  cameraPosition,
  cubeTexture,
  equirectUV,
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
  texture,
  uniform,
  vec3,
} from 'three/tsl';
import type { SunLight } from 'three/addons/lights/SunLight.js';
import { sky } from 'three/addons/objects/SkyMesh.js';
import type { Hdri } from '../assets/load-hdri.ts';
import type { QualitySettings } from '../gpu/quality.ts';
import { createSun } from './sun-light.ts';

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
  /** Épaisseur de la brume, en mètres : elle stagne au sol et laisse dépasser les sommets. */
  readonly hazeHeight: number;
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
  hazeHeight: 40,
  groundColor: '#9a6a45',
};

const CUBE_SIZE = 512;
const SUN_RADIUS = 0.018; // rad : deux fois le vrai soleil, plus lisible à l'écran
const SUN_DISC = 40;
/** Luminance moyenne donnée au ciel d'un panorama, quelle que soit l'exposition de la photo. */
const SKY_LUMINANCE = 0.75;
/** Luminance vers laquelle tend le halo du soleil. Au-delà, c'est le rôle de la lumière directe. */
const HALO_LIMIT = 6;
/** Hauteur, en radians, où un panorama montre encore des arbres ou des toits. */
const SKYLINE = (4 * Math.PI) / 180;

/**
 * Bande d'horizon à garder à sa taille réelle quand on relève le soleil d'un panorama : étirés avec le
 * ciel, les arbres de la photo deviendraient des flèches. Rien à protéger si le ciel est tassé.
 */
export const keptHorizon = (sunHeight: number, photoSunHeight: number): number =>
  sunHeight > photoSunHeight ? Math.min(SKYLINE, photoSunHeight / 2) : 0;

/**
 * Soleil à ombres en cascade, ciel, reflets et brume, tous issus d'une même source : un panorama HDR
 * photographié, tourné pour que son soleil tombe à l'endroit réglé, ou à défaut un ciel calculé.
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
  readonly #hazeHeight = uniform(40);
  readonly #hdri: Hdri | null;
  /** Rotation qui amène le soleil du panorama à la bonne direction. */
  readonly #turn = uniform(0);
  /** Hauteur voulue du soleil, en radians. */
  readonly #sunHeight = uniform(0.2);
  /** Voir `keptHorizon`. */
  readonly #kept = uniform(0);
  #settings: AtmosphereSettings;

  /** @internal Utiliser `context.createAtmosphere`. */
  constructor(renderer: WebGPURenderer, scene: Scene, quality: QualitySettings, settings: Partial<AtmosphereSettings>, hdri: Hdri | null) {
    this.#renderer = renderer;
    this.#scene = scene;
    this.#hdri = hdri;
    this.#pmrem = new PMREMGenerator(renderer);

    this.sun = createSun();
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
    const drawn = mix(colored, this.#ground, smoothstep(0.0, -0.05, direction.y)) as unknown as Node<'vec3'>;
    const material = new MeshBasicNodeMaterial({ side: BackSide, fog: false, toneMapped: false });
    material.colorNode = hdri ? this.#photograph(hdri, direction as unknown as Node<'vec3'>) : drawn;
    this.#skyScene.add(new Mesh(new SphereGeometry(5, 64, 32), material));

    const towards = normalWorldGeometry;
    const disc = smoothstep(Math.cos(SUN_RADIUS), Math.cos(SUN_RADIUS * 0.8), dot(towards, this.#sunDirection));
    scene.backgroundNode = this.#skyAt(towards, 0.004, 0).add(this.#sunColor.mul(disc.mul(SUN_DISC)));

    const view = positionWorld.sub(cameraPosition);
    const distance = view.length().div(this.#visibility);
    // La densité décroît avec l'altitude : moyenne exacte le long du regard, entre l'œil et le point visé.
    const [eye, point] = [cameraPosition.y.div(this.#hazeHeight), positionWorld.y.div(this.#hazeHeight)];
    const climb = point.sub(eye);
    const steady = climb.abs().lessThan(0.01).select(float(0.01), climb);
    const density = eye.negate().exp().sub(eye.add(steady).negate().exp()).div(steady).clamp(0, 1.5);
    const haze = distance.mul(distance).mul(density).negate().exp().oneMinus();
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
    this.#hdri?.texture.dispose();
  }

  /** Couleur du ciel dans une direction, jamais plus bas que `floor` : sous l'horizon, c'est la brume. */
  #skyAt(direction: typeof normalWorldGeometry, floor: number, blur: number) {
    const lifted = normalize(vec3(direction.x, max(direction.y, float(floor)), direction.z));
    return cubeTexture(this.#cube.texture, lifted).level(float(blur)).rgb.mul(this.#skyIntensity);
  }

  /** Panorama HDR dans une direction : soleil retiré (la lumière directe s'en charge), sol teinté comme celui du jeu. */
  #photograph(hdri: Hdri, direction: Node<'vec3'>): Node<'vec3'> {
    const height = direction.y.clamp(-1, 1).asin();
    // Hauteurs étirées de l'horizon au soleil, puis du soleil au zénith : son halo suit `sunElevation`.
    const seen = float(hdri.sunElevation);
    const stretched = height.sub(this.#kept).div(this.#sunHeight.sub(this.#kept)).mul(seen.sub(this.#kept)).add(this.#kept);
    const below = height.lessThan(this.#kept).select(height, stretched);
    const above = height.sub(this.#sunHeight).div(float(Math.PI / 2).sub(this.#sunHeight)).mul(float(Math.PI / 2).sub(seen)).add(seen);
    const lifted = height.lessThan(0).select(height, height.lessThan(this.#sunHeight).select(below, above));
    const flat = normalize(vec3(direction.x, 0, direction.z).add(vec3(1e-5, 0, 0)));
    const [cos, sin] = [this.#turn.cos(), this.#turn.sin()];
    const turned = vec3(flat.x.mul(cos).add(flat.z.mul(sin)), 0, flat.z.mul(cos).sub(flat.x.mul(sin)));
    const towards = turned.mul(lifted.cos()).add(vec3(0, lifted.sin(), 0));
    const photo = texture(hdri.texture, equirectUV(towards)).level(float(0)).rgb;
    const light = luminance(photo);

    const exposed = photo.mul(SKY_LUMINANCE / Math.max(hdri.skyLuminance, 1e-3));
    const bright = luminance(exposed);
    const softened = exposed.div(bright.div(HALO_LIMIT).add(1));
    const ground = this.#ground.mul(light.div(Math.max(hdri.groundLuminance, 1e-3)).clamp(0.3, 2));
    const sunwards = max(dot(direction, this.#sunDirection), 0);
    const warmth = sunwards.pow(8).mul(0.7).add(sunwards.mul(0.2)).mul(max(direction.y, 0).mul(-4).exp().mul(0.7).add(0.3)).min(1);
    const warmed = softened.mul(mix(vec3(1), this.#sunColor.mul(1.2), warmth));
    return mix(warmed, ground, smoothstep(0.0, -0.03, direction.y)) as unknown as Node<'vec3'>;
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
    this.#hazeHeight.value = settings.hazeHeight;
    this.#sunHeight.value = Math.max(0.01, elevation);
    if (this.#hdri) {
      this.#turn.value = azimuth - this.#hdri.sunAzimuth;
      this.#kept.value = keptHorizon(this.#sunHeight.value, this.#hdri.sunElevation);
    }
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
