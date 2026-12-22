import { MathUtils, Vector3, type PerspectiveCamera } from 'three/webgpu';
import type { Point3 } from '../assets/collider.ts';
import { ease } from './easing.ts';
import { Spring } from './spring.ts';

export type CameraMode = 'tps' | 'topdown' | 'chase';

export interface CameraPreset {
  /** Distance au point visé, en mètres. */
  readonly distance: number;
  /** Hauteur du point visé au-dessus de la cible, en mètres. */
  readonly height: number;
  /** Angle de plongée, en degrés. */
  readonly pitch: number;
  /** Champ de vision vertical, en degrés. Élargi seul sur un écran en portrait. */
  readonly fov: number;
  /** Raideur du ressort de suivi, en Hz : plus haut = plus nerveux. */
  readonly followHz: number;
  /** Raideur du ressort de rotation, en Hz. */
  readonly turnHz: number;
  /** 1 = aucun rebond ; moins de 1 = léger dépassement. */
  readonly damping: number;
  /** Anticipation : secondes de déplacement ajoutées devant la cible. */
  readonly lookAhead: number;
}

export const CAMERA_PRESETS: Readonly<Record<CameraMode, CameraPreset>> = {
  /** Troisième personne : le joueur oriente la vue. */
  tps: { distance: 5.5, height: 1.4, pitch: 18, fov: 55, followHz: 3.2, turnHz: 9, damping: 1, lookAhead: 0 },
  /** Vue de dessus, orientation fixe : le haut de l'écran est toujours -Z. */
  topdown: { distance: 15, height: 0, pitch: 62, fov: 45, followHz: 2, turnHz: 3, damping: 1, lookAhead: 0.25 },
  /** Poursuite : la vue se replace derrière la cible, avec un léger dépassement. */
  chase: { distance: 7, height: 1.2, pitch: 16, fov: 62, followHz: 2.6, turnHz: 1.3, damping: 0.85, lookAhead: 0.12 },
};

export interface CameraTarget {
  readonly position: Point3;
  readonly velocity?: Point3;
  /** Direction de la cible, en radians : 0 regarde vers +Z, PI/2 vers +X. */
  readonly heading?: number;
}

export interface CameraRigOptions {
  readonly mode?: CameraMode;
  /** Lue à chaque pas de simulation, après la physique. */
  readonly target: () => CameraTarget;
  /** Distance du premier obstacle depuis `origin`, ou `null`. Évite de traverser les murs. */
  readonly obstacle?: (origin: Vector3, direction: Vector3, maxDistance: number) => number | null;
}

const TOPDOWN_YAW = Math.PI;
const PITCH_LIMITS = [-15, 80] as const; // degrés
const SWITCH_TIME = 0.6; // s : les ressorts repartent doucement après un changement de vue
const WALL_MARGIN = 0.25;
const MIN_DISTANCE = 0.6;
const MIN_HORIZONTAL_FOV = 40; // degrés
const CHANNELS = ['x', 'y', 'z', 'yaw', 'pitch', 'distance', 'fov'] as const;
type Channel = (typeof CHANNELS)[number];
type Pose = Record<Channel, number>;

const shortestTurn = (from: number, to: number) => Math.atan2(Math.sin(to - from), Math.cos(to - from));

/**
 * Caméra à ressorts, simulée au pas fixe puis interpolée. Toutes les vues partagent les mêmes
 * ressorts : passer de l'une à l'autre donne une transition continue, sans code dédié.
 */
export class CameraRig {
  readonly #camera: PerspectiveCamera;
  readonly #options: CameraRigOptions;
  readonly #presets: Record<CameraMode, CameraPreset> = { ...CAMERA_PRESETS };
  readonly #springs: Record<Channel, Spring>;
  #previous: Pose;
  #current: Pose;
  #mode: CameraMode;
  #orbitYaw = 0;
  #orbitPitch = 0;
  #started = false;
  #sinceSwitch = SWITCH_TIME;
  readonly #pivot = new Vector3();
  readonly #direction = new Vector3();

  constructor(camera: PerspectiveCamera, options: CameraRigOptions) {
    this.#camera = camera;
    this.#options = options;
    this.#mode = options.mode ?? 'tps';
    this.#springs = Object.fromEntries(CHANNELS.map((name) => [name, new Spring()])) as Record<Channel, Spring>;
    this.#previous = this.#read();
    this.#current = this.#previous;
  }

  get mode(): CameraMode {
    return this.#mode;
  }

  set mode(mode: CameraMode) {
    if (mode === this.#mode) return;
    this.#mode = mode;
    this.#sinceSwitch = 0;
    // La vue libre reprend l'orientation du moment : elle ne pivote pas toute seule.
    this.#orbitYaw = this.#springs.yaw.value;
    this.#orbitPitch = 0;
  }

  /** Direction horizontale de la vue, même convention que `CameraTarget.heading`. */
  get yaw(): number {
    return this.#springs.yaw.value;
  }

  /** Règle un preset à la volée ; les ressorts lissent le changement. */
  tune(mode: CameraMode, settings: Partial<CameraPreset>): void {
    this.#presets[mode] = { ...this.#presets[mode], ...settings };
  }

  /** Tourne la vue libre (`tps`) vers la droite et vers le haut, en radians. Sans effet ailleurs. */
  look(right: number, up: number): void {
    if (this.#mode !== 'tps') return;
    this.#orbitYaw -= right;
    const base = this.#presets.tps.pitch;
    const [min, max] = PITCH_LIMITS;
    this.#orbitPitch = MathUtils.clamp(this.#orbitPitch - MathUtils.radToDeg(up), min - base, max - base);
  }

  /** Replace la caméra sans transition, par exemple après une téléportation. */
  snap(): void {
    this.#started = false;
  }

  /** @internal Appelé par le moteur à chaque pas, après la physique. */
  step(dt: number): void {
    const preset = this.#presets[this.#mode];
    const { position, velocity, heading = 0 } = this.#options.target();
    const goal: Pose = {
      x: position.x + (velocity?.x ?? 0) * preset.lookAhead,
      y: position.y + preset.height,
      z: position.z + (velocity?.z ?? 0) * preset.lookAhead,
      yaw: 0,
      pitch: preset.pitch + (this.#mode === 'tps' ? this.#orbitPitch : 0),
      distance: preset.distance,
      fov: preset.fov,
    };
    const springs = this.#springs;
    if (!this.#started) this.#orbitYaw = heading;
    const yaw = { tps: this.#orbitYaw, topdown: TOPDOWN_YAW, chase: heading }[this.#mode];
    goal.yaw = this.#started ? springs.yaw.value + shortestTurn(springs.yaw.value, yaw) : yaw;

    this.#sinceSwitch += dt;
    const softness = MathUtils.lerp(0.2, 1, ease.inQuad(this.#sinceSwitch / SWITCH_TIME));
    for (const name of CHANNELS) {
      // Le suivi de la cible, lui, garde toute sa raideur : elle ne sort jamais du cadre.
      const isTracking = name === 'x' || name === 'y' || name === 'z';
      const isTurning = name === 'yaw' || name === 'pitch';
      const hz = (isTurning ? preset.turnHz : preset.followHz) * (isTracking ? 1 : softness);
      if (this.#started) springs[name].step(goal[name], hz, preset.damping, dt);
      else springs[name].snap(goal[name]);
    }

    if (this.#mode !== 'topdown' && this.#options.obstacle) {
      this.#aim(this.#read());
      const reach = springs.distance.value + WALL_MARGIN;
      const hit = this.#options.obstacle(this.#pivot, this.#direction, reach);
      if (hit !== null) springs.distance.snap(Math.max(MIN_DISTANCE, hit - WALL_MARGIN));
    }

    const pose = this.#read();
    this.#previous = this.#started ? this.#current : pose;
    this.#current = pose;
    this.#started = true;
  }

  /** @internal Appelé par le moteur à chaque image. */
  apply(alpha: number): void {
    if (!this.#started) return;
    const pose = Object.fromEntries(
      CHANNELS.map((name) => [name, MathUtils.lerp(this.#previous[name], this.#current[name], alpha)]),
    ) as Pose;
    const camera = this.#camera;
    this.#aim(pose);
    camera.position.copy(this.#pivot).addScaledVector(this.#direction, pose.distance);
    camera.lookAt(this.#pivot);

    const narrowest = Math.tan(MathUtils.degToRad(MIN_HORIZONTAL_FOV / 2)) / camera.aspect;
    const fov = Math.max(pose.fov, MathUtils.radToDeg(2 * Math.atan(narrowest)));
    if (Math.abs(fov - camera.fov) > 0.001) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
  }

  /** Point visé, et direction qui va de ce point vers la caméra. */
  #aim({ x, y, z, yaw, pitch }: Pose): void {
    const tilt = MathUtils.degToRad(pitch);
    this.#pivot.set(x, y, z);
    this.#direction.set(-Math.sin(yaw) * Math.cos(tilt), Math.sin(tilt), -Math.cos(yaw) * Math.cos(tilt));
  }

  #read(): Pose {
    return Object.fromEntries(CHANNELS.map((name) => [name, this.#springs[name].value])) as Pose;
  }
}
