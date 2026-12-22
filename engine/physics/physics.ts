import type * as Rapier from '@dimforge/rapier3d-compat';
import { Quaternion, Vector3, type Object3D } from 'three/webgpu';
import type { Collider, Point3 } from '../assets/collider.ts';
import { SIMULATION_HZ } from '../core/fixed-loop.ts';

export interface PhysicsOptions {
  /** Accélération verticale en m/s², négative vers le bas. Par défaut -9,81. */
  readonly gravity?: number;
}

export interface BodyOptions {
  /** `fixed` : décor immobile. `dynamic` : soumis à la gravité et aux chocs. */
  readonly type: 'dynamic' | 'fixed';
  /** Volume simplifié, tel que fourni par `loadAsset`. */
  readonly collider: Collider;
  /** Objet 3D déplacé par la physique. À placer directement dans la scène, sans parent transformé. */
  readonly object?: Object3D;
  /** Position de départ. Par défaut : celle de `object`, sinon l'origine. */
  readonly position?: Point3;
  /** Orientation de départ. Par défaut : celle de `object`, sinon aucune. */
  readonly rotation?: Quaternion;
  /** En kg. Par défaut : volume × 100 kg/m³ (objet creux). */
  readonly mass?: number;
  /** 0 = glisse parfaitement, même contre une surface rugueuse. Par défaut 0,6. */
  readonly friction?: number;
  /** Rebond, de 0 à 1. Par défaut 0. */
  readonly restitution?: number;
  /** Interdit toute rotation : personnage qui reste debout. */
  readonly upright?: boolean;
}

export interface Impact {
  /** Vitesse de rapprochement au moment du choc, en m/s. */
  readonly speed: number;
  readonly other: PhysicsBody;
}

export interface RayHit {
  readonly distance: number;
  readonly normal: Point3;
  readonly body: PhysicsBody;
}

export interface RayOptions {
  readonly ignore?: PhysicsBody;
  /** Ne considère que le décor immobile. */
  readonly fixedOnly?: boolean;
}

/** Monde physique. Le moteur seul le fait avancer, une fois par pas de simulation. */
export interface Physics {
  gravity: number;
  add(options: BodyOptions): PhysicsBody;
  remove(body: PhysicsBody): void;
  raycast(origin: Point3, direction: Point3, maxDistance: number, options?: RayOptions): RayHit | null;
  /** `true` si le corps, supposé debout, repose sur quelque chose. */
  isGrounded(body: PhysicsBody, tolerance?: number): boolean;
}

/** Corps physique. Sa position est celle de la base de l'asset, comme pour l'objet 3D. */
export class PhysicsBody {
  readonly type: BodyOptions['type'];
  readonly collider: Collider;
  readonly object: Object3D | undefined;
  /** @internal */
  readonly raw: Rapier.RigidBody;
  readonly #listeners = new Set<(impact: Impact) => void>();
  readonly #position = new Vector3();
  readonly #rotation = new Quaternion();
  readonly #previousPosition = new Vector3();
  readonly #previousRotation = new Quaternion();
  readonly #incoming = new Vector3();

  /** @internal Utiliser `physics.add`. */
  constructor(options: BodyOptions, raw: Rapier.RigidBody) {
    this.type = options.type;
    this.collider = options.collider;
    this.object = options.object;
    this.raw = raw;
    this.read();
    this.save();
  }

  /** Position après le dernier pas. À lire, jamais à modifier : voir `teleport`. */
  get position(): Readonly<Vector3> {
    return this.#position;
  }

  get rotation(): Readonly<Quaternion> {
    return this.#rotation;
  }

  get velocity(): Point3 {
    return this.raw.linvel();
  }

  setVelocity(velocity: Point3): void {
    this.raw.setLinvel(velocity, true);
  }

  /** Impulsion en kg·m/s, appliquée au centre de masse ou au point donné. */
  applyImpulse(impulse: Point3, at?: Point3): void {
    if (at) this.raw.applyImpulseAtPoint(impulse, at, true);
    else this.raw.applyImpulse(impulse, true);
  }

  /** Déplace le corps d'un coup et annule son élan, sans trajet visible entre les deux points. */
  teleport(position: Point3): void {
    this.raw.setTranslation(position, true);
    this.raw.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.raw.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.read();
    this.save();
  }

  /** Appelé à chaque début de contact. Retourne la fonction de désabonnement. */
  onImpact(listener: (impact: Impact) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** @internal */
  save(): void {
    this.#previousPosition.copy(this.#position);
    this.#previousRotation.copy(this.#rotation);
    this.#incoming.copy(this.raw.linvel());
  }

  /** @internal */
  read(): void {
    this.#position.copy(this.raw.translation());
    this.#rotation.copy(this.raw.rotation());
  }

  /** @internal */
  interpolate(alpha: number): void {
    this.object?.position.lerpVectors(this.#previousPosition, this.#position, alpha);
    this.object?.quaternion.slerpQuaternions(this.#previousRotation, this.#rotation, alpha);
  }

  /** @internal Vitesse juste avant le pas en cours, donc avant la réponse au choc. */
  get incomingVelocity(): Readonly<Vector3> {
    return this.#incoming;
  }

  /** @internal */
  notify(impact: Impact): void {
    for (const listener of this.#listeners) listener(impact);
  }
}

const DENSITY = 100; // kg/m³

/** @internal Partie réservée au moteur : c'est elle qui garantit l'avance au pas fixe. */
export class RapierPhysics implements Physics {
  readonly #rapier: typeof Rapier;
  readonly #world: Rapier.World;
  readonly #events: Rapier.EventQueue;
  readonly #bodies = new Map<number, PhysicsBody>();

  /** Import dynamique : un jeu sans physique démarre sans attendre Rapier (WASM, 4,3 Mo). */
  static async create(options: PhysicsOptions = {}): Promise<RapierPhysics> {
    const rapier = await import('@dimforge/rapier3d-compat');
    await rapier.init();
    return new RapierPhysics(rapier, options);
  }

  private constructor(rapier: typeof Rapier, { gravity = -9.81 }: PhysicsOptions) {
    this.#rapier = rapier;
    this.#world = new rapier.World({ x: 0, y: gravity, z: 0 });
    this.#world.timestep = 1 / SIMULATION_HZ;
    this.#events = new rapier.EventQueue(true);
  }

  get gravity(): number {
    return this.#world.gravity.y;
  }

  set gravity(value: number) {
    this.#world.gravity = { x: 0, y: value, z: 0 };
    // Un corps endormi ignorerait la nouvelle gravité.
    for (const body of this.#bodies.values()) body.raw.wakeUp();
  }

  add(options: BodyOptions): PhysicsBody {
    const rapier = this.#rapier;
    const { type, collider, object, friction = 0.6, restitution = 0, mass, upright = false } = options;
    const position = options.position ?? object?.position ?? { x: 0, y: 0, z: 0 };
    const description = type === 'fixed' ? rapier.RigidBodyDesc.fixed() : rapier.RigidBodyDesc.dynamic();
    description
      .setTranslation(position.x, position.y, position.z)
      .setRotation(options.rotation ?? object?.quaternion ?? new Quaternion())
      .setCcdEnabled(type === 'dynamic');
    if (upright) description.lockRotations();
    const raw = this.#world.createRigidBody(description);

    const shape =
      collider.shape === 'box'
        ? rapier.ColliderDesc.cuboid(collider.size.x / 2, collider.size.y / 2, collider.size.z / 2)
        : rapier.ColliderDesc.capsule(Math.max(0, collider.height / 2 - collider.radius), collider.radius);
    shape
      .setTranslation(collider.center.x, collider.center.y, collider.center.z)
      .setFriction(friction)
      .setRestitution(restitution)
      .setActiveEvents(type === 'dynamic' ? rapier.ActiveEvents.COLLISION_EVENTS : rapier.ActiveEvents.NONE);
    if (friction === 0) shape.setFrictionCombineRule(rapier.CoefficientCombineRule.Min);
    if (mass === undefined) shape.setDensity(DENSITY);
    else shape.setMass(mass);

    const body = new PhysicsBody(options, raw);
    this.#bodies.set(this.#world.createCollider(shape, raw).handle, body);
    return body;
  }

  remove(body: PhysicsBody): void {
    for (const [handle, candidate] of this.#bodies) {
      if (candidate !== body) continue;
      this.#bodies.delete(handle);
      this.#world.removeRigidBody(body.raw);
    }
  }

  raycast(origin: Point3, direction: Point3, maxDistance: number, options: RayOptions = {}): RayHit | null {
    const rapier = this.#rapier;
    const hit = this.#world.castRayAndGetNormal(
      new rapier.Ray(origin, direction),
      maxDistance,
      true,
      options.fixedOnly ? rapier.QueryFilterFlags.ONLY_FIXED : undefined,
      undefined,
      undefined,
      options.ignore?.raw,
    );
    const body = hit && this.#bodies.get(hit.collider.handle);
    return body ? { distance: hit.timeOfImpact, normal: hit.normal, body } : null;
  }

  isGrounded(body: PhysicsBody, tolerance = 0.06): boolean {
    const { collider, position } = body;
    const radius = collider.shape === 'box' ? Math.min(collider.size.x, collider.size.z) / 2 : collider.radius;
    const base = collider.center.y - (collider.shape === 'box' ? collider.size.y : collider.height) / 2;
    // Sphère un peu plus étroite que le corps : un mur touché de côté ne compte pas comme un sol.
    const probe = radius * 0.9;
    const hit = this.#world.castShape(
      { x: position.x + collider.center.x, y: position.y + base + radius, z: position.z + collider.center.z },
      { x: 0, y: 0, z: 0, w: 1 },
      { x: 0, y: -1, z: 0 },
      new this.#rapier.Ball(probe),
      0,
      radius - probe + tolerance,
      true,
      undefined,
      undefined,
      undefined,
      body.raw,
    );
    return hit !== null;
  }

  step(): void {
    for (const body of this.#bodies.values()) if (body.type === 'dynamic') body.save();
    this.#world.step(this.#events);
    for (const body of this.#bodies.values()) if (body.type === 'dynamic') body.read();

    this.#events.drainCollisionEvents((handleA, handleB, started) => {
      const a = this.#bodies.get(handleA);
      const b = this.#bodies.get(handleB);
      if (!started || !a || !b) return;
      const speed = this.#closingSpeed(handleA, handleB, a, b);
      a.notify({ speed, other: b });
      b.notify({ speed, other: a });
    });
  }

  interpolate(alpha: number): void {
    for (const body of this.#bodies.values()) if (body.type === 'dynamic') body.interpolate(alpha);
  }

  dispose(): void {
    this.#bodies.clear();
    this.#events.free();
    this.#world.free();
  }

  #closingSpeed(handleA: number, handleB: number, a: PhysicsBody, b: PhysicsBody): number {
    const relative = new Vector3().copy(a.incomingVelocity).sub(b.incomingVelocity);
    let speed: number | null = null;
    this.#world.contactPair(this.#world.getCollider(handleA), this.#world.getCollider(handleB), (manifold) => {
      const { x, y, z } = manifold.normal();
      speed = Math.max(speed ?? 0, Math.abs(relative.x * x + relative.y * y + relative.z * z));
    });
    return speed ?? relative.length();
  }
}
