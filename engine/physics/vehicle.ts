import type * as Rapier from '@dimforge/rapier3d-compat';
import { MathUtils, Quaternion, Vector3, type Object3D } from 'three/webgpu';
import type { Point3 } from '../assets/collider.ts';
import type { PhysicsBody } from './physics.ts';

export interface VehicleWheel {
  /** Centre du moyeu au repos, dans le repère de l'asset. */
  readonly position: Point3;
  readonly radius: number;
  /** Pièce 3D à animer (braquage, rotation, suspension), par exemple un nœud du `.glb`. */
  readonly object?: Object3D;
  readonly steers?: boolean;
  readonly powered?: boolean;
  /** Bloquée par le frein à main. */
  readonly handbrake?: boolean;
}

export interface VehicleTuning {
  /** Vitesse maximale en marche avant, en m/s. */
  readonly topSpeed: number;
  /** Accélération à basse vitesse, en m/s². */
  readonly acceleration: number;
  /** Décélération au freinage, en m/s². */
  readonly braking: number;
  /** Braquage maximal à l'arrêt, en degrés. Réduit seul avec la vitesse. */
  readonly steerAngle: number;
  /** Adhérence des pneus : 1 = piste, plus bas = glisse. */
  readonly grip: number;
  /** Part d'adhérence latérale gardée par les roues bloquées au frein à main. */
  readonly drift: number;
  /** Raideur de la suspension, en Hz. */
  readonly suspensionHz: number;
}

export const VEHICLE_TUNING: VehicleTuning = {
  topSpeed: 30,
  acceleration: 11,
  braking: 18,
  steerAngle: 34,
  grip: 1,
  drift: 0.5,
  suspensionHz: 2.4,
};

export interface VehicleOptions {
  readonly body: PhysicsBody;
  readonly wheels: readonly VehicleWheel[];
  readonly tuning?: Partial<VehicleTuning>;
}

export interface VehicleControls {
  /** De -1 (freine, puis recule) à 1 (accélère). */
  readonly throttle: number;
  /** De -1 (gauche) à 1 (droite). */
  readonly steer: number;
  readonly handbrake?: boolean;
}

const SUSPENSION_TRAVEL = 0.22; // m
const STEER_SPEED = 7; // 1/s : rapidité du volant
const REVERSE_RATIO = 0.35; // vitesse de recul / vitesse maximale
const COAST_BRAKING = 1.6; // m/s² sans accélérateur
const SLIDE_ASSIST = 6; // 1/s
const DOWN = { x: 0, y: -1, z: 0 };
const AXLE = { x: -1, y: 0, z: 0 };
const X_AXIS = new Vector3(1, 0, 0);
const Y_AXIS = new Vector3(0, 1, 0);

interface WheelPose {
  drop: number;
  steer: number;
  spin: number;
}

/** Véhicule arcade : châssis physique porté par des rayons-suspensions. */
export class Vehicle {
  readonly body: PhysicsBody;
  /** @internal */
  readonly raw: Rapier.DynamicRayCastVehicleController;
  readonly #wheels: readonly VehicleWheel[];
  readonly #rest: readonly { position: Vector3; rotation: Quaternion }[];
  #previous: WheelPose[];
  #current: WheelPose[];
  #tuning: VehicleTuning;
  #gravity: number;
  /** Hauteur d'attache des suspensions au-dessus du moyeu au repos. */
  #mount = 0;
  #controls: Required<VehicleControls> = { throttle: 0, steer: 0, handbrake: false };
  #steer = 0;
  #speed = 0;
  #slip = 0;
  #braking = false;
  readonly #forward = new Vector3();
  readonly #side = new Vector3();
  readonly #spinTurn = new Quaternion();

  /** @internal Utiliser `physics.addVehicle`. */
  constructor(
    { body, wheels, tuning }: VehicleOptions,
    raw: Rapier.DynamicRayCastVehicleController,
    gravity: number,
  ) {
    if (wheels.length < 3) throw new RangeError('Un véhicule a au moins 3 roues');
    this.body = body;
    this.raw = raw;
    this.#wheels = wheels;
    this.#tuning = { ...VEHICLE_TUNING, ...tuning };
    this.#rest = wheels.map(({ object }) => ({
      position: object?.position.clone() ?? new Vector3(),
      rotation: object?.quaternion.clone() ?? new Quaternion(),
    }));
    raw.indexUpAxis = 1;
    raw.setIndexForwardAxis = 2;
    for (const { position, radius } of wheels) {
      raw.addWheel(position, DOWN, AXLE, SUSPENSION_TRAVEL, radius);
    }
    this.#previous = wheels.map(() => ({ drop: 0, steer: 0, spin: 0 }));
    this.#current = this.#previous;
    this.#gravity = gravity;
    this.#applyTuning();
  }

  /** Vitesse le long du véhicule, en m/s ; négative en marche arrière. */
  get speed(): number {
    return this.#speed;
  }

  /** Vitesse de glisse latérale, en m/s : utile pour la poussière et les crissements. */
  get slip(): number {
    return this.#slip;
  }

  /** Direction, en radians : 0 regarde vers +Z. À donner telle quelle à la caméra. */
  get heading(): number {
    this.#forward.set(0, 0, 1).applyQuaternion(this.body.rotation);
    return Math.atan2(this.#forward.x, this.#forward.z);
  }

  /** `true` quand les freins agissent, frein à main compris. */
  get isBraking(): boolean {
    return this.#braking;
  }

  /** Nombre de roues au sol. */
  get wheelsOnGround(): number {
    return this.#wheels.filter((_, i) => this.raw.wheelIsInContact(i)).length;
  }

  /** Point de contact d'une roue avec le sol, ou `null` si elle est en l'air. */
  contact(index: number): Point3 | null {
    return this.raw.wheelIsInContact(index) ? this.raw.wheelContactPoint(index) : null;
  }

  /** Commandes du pas courant. À appeler dans `update`, avant la physique. */
  drive({ throttle, steer, handbrake = false }: VehicleControls): void {
    this.#controls = { throttle: MathUtils.clamp(throttle, -1, 1), steer: MathUtils.clamp(steer, -1, 1), handbrake };
  }

  tune(tuning: Partial<VehicleTuning>): void {
    this.#tuning = { ...this.#tuning, ...tuning };
    this.#applyTuning();
  }

  /** Remet volant, roues et élan à zéro après une téléportation du châssis. */
  reset(): void {
    this.#steer = 0;
    this.#speed = 0;
    this.#slip = 0;
    this.#controls = { throttle: 0, steer: 0, handbrake: false };
    this.#previous = this.#current = this.#wheels.map(() => ({ drop: 0, steer: 0, spin: 0 }));
  }

  #applyTuning(): void {
    // La force de suspension de Rapier est proportionnelle à la masse du châssis.
    const omega = 2 * Math.PI * this.#tuning.suspensionHz;
    const stiffness = (omega * omega) / this.#wheels.length;
    for (let i = 0; i < this.#wheels.length; i += 1) {
      this.raw.setWheelSuspensionStiffness(i, stiffness);
      this.raw.setWheelSuspensionCompression(i, (2 * 0.45 * omega) / this.#wheels.length);
      this.raw.setWheelSuspensionRelaxation(i, (2 * 0.6 * omega) / this.#wheels.length);
      this.raw.setWheelMaxSuspensionTravel(i, SUSPENSION_TRAVEL);
      this.raw.setWheelMaxSuspensionForce(i, this.body.raw.mass() * 40);
    }
    // Compense l'enfoncement dû au poids : au repos, les roues sont à leur place dans l'asset.
    const sag = Math.min(SUSPENSION_TRAVEL, Math.abs(this.#gravity) / (omega * omega));
    this.#mount = SUSPENSION_TRAVEL - sag;
    this.#wheels.forEach(({ position: { x, y, z } }, i) => {
      this.raw.setWheelChassisConnectionPointCs(i, { x, y: y + this.#mount, z });
    });
  }

  /** @internal */
  set gravity(value: number) {
    this.#gravity = value;
    this.#applyTuning();
  }

  /** @internal */
  step(dt: number): void {
    const { body, raw } = this;
    const tuning = this.#tuning;
    const { throttle, steer, handbrake } = this.#controls;
    const velocity = body.velocity;
    this.#forward.set(0, 0, 1).applyQuaternion(body.rotation);
    this.#side.set(1, 0, 0).applyQuaternion(body.rotation);
    const speed = this.#forward.dot(velocity);
    this.#slip = Math.abs(this.#side.dot(velocity));

    // Le braquage diminue avec la vitesse : précis à fond, agile à l'arrêt.
    const ratio = Math.min(1, Math.abs(speed) / tuning.topSpeed);
    const limit = MathUtils.degToRad(tuning.steerAngle) * MathUtils.lerp(1, 0.28, Math.sqrt(ratio));
    this.#steer = MathUtils.damp(this.#steer, -steer * limit, STEER_SPEED, dt);

    const mass = body.raw.mass();
    const wantsStop = throttle !== 0 && Math.abs(speed) > 0.8 && Math.sign(throttle) !== Math.sign(speed);
    const top = throttle < 0 ? tuning.topSpeed * REVERSE_RATIO : tuning.topSpeed;
    // Accélération franche, qui s'efface en approchant de la vitesse maximale.
    const pull = wantsStop ? 0 : throttle * tuning.acceleration * Math.max(0, 1 - (Math.abs(speed) / top) ** 2);
    const slow = wantsStop ? tuning.braking * Math.abs(throttle) : throttle === 0 ? COAST_BRAKING : 0;
    this.#braking = wantsStop || handbrake;

    const powered = this.#wheels.filter((wheel) => wheel.powered).length || 1;
    this.#wheels.forEach((wheel, i) => {
      const isLocked = handbrake && wheel.handbrake === true;
      raw.setWheelSteering(i, wheel.steers ? this.#steer : 0);
      raw.setWheelEngineForce(i, wheel.powered && !isLocked ? (pull * mass) / powered : 0);
      // Le frein de Rapier est une impulsion maximale par pas.
      const braking = slow + (isLocked ? tuning.braking * 0.5 : 0);
      raw.setWheelBrake(i, (braking * mass * dt) / this.#wheels.length);
      raw.setWheelFrictionSlip(i, 2.4 * tuning.grip * (isLocked ? tuning.drift : 1));
      raw.setWheelSideFrictionStiffness(i, isLocked ? tuning.drift : 1);
    });
    // Aide au contre-braquage : la glisse freine la rotation, la dérive ne finit pas en tête-à-queue.
    body.raw.setAngularDamping(this.wheelsOnGround > 0 ? 0.4 + Math.min(SLIDE_ASSIST, this.#slip) : 0.4);
    raw.updateVehicle(dt);
    this.#speed = speed;

    this.#previous = this.#current;
    this.#current = this.#wheels.map((wheel, i) => {
      const isLocked = handbrake && wheel.handbrake === true;
      const length = raw.wheelSuspensionLength(i) ?? this.#mount;
      return {
        drop: this.#mount - length,
        steer: wheel.steers ? this.#steer : 0,
        spin: this.#previous[i]!.spin + (isLocked ? 0 : (speed * dt) / wheel.radius),
      };
    });
  }

  /** @internal */
  interpolate(alpha: number): void {
    this.#wheels.forEach(({ object }, i) => {
      if (!object) return;
      const [from, to, rest] = [this.#previous[i]!, this.#current[i]!, this.#rest[i]!];
      const mix = (key: keyof WheelPose) => MathUtils.lerp(from[key], to[key], alpha);
      object.position.copy(rest.position);
      object.position.y += mix('drop');
      object.quaternion
        .setFromAxisAngle(Y_AXIS, mix('steer'))
        .multiply(this.#spinTurn.setFromAxisAngle(X_AXIS, mix('spin')))
        .multiply(rest.rotation);
    });
  }
}
