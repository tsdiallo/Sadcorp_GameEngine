import { ease, THREE, type Axis2, type CameraMode, type Collider, type Physics } from '@engine';

const RADIUS = 0.35;
const HEIGHT = 1.5;
const COLLIDER: Collider = {
  shape: 'capsule',
  center: { x: 0, y: HEIGHT / 2, z: 0 },
  radius: RADIUS,
  height: HEIGHT,
};
const START_HEADING = Math.PI; // vers -Z
const COYOTE_TIME = 0.1; // s : saut encore accepté juste après avoir quitté le sol
const JUMP_BUFFER = 0.12; // s : saut demandé juste avant de toucher le sol
const AIR_CONTROL = 0.5;
const TURN_SPEED = 14; // rad/s
const STEER_SPEED = 2.6; // rad/s, en vue de poursuite
const SQUASH_TIME = 0.45; // s

export interface PlayerSettings {
  readonly speed: number;
  readonly acceleration: number;
  readonly jumpHeight: number;
}

export interface PlayerCommands {
  readonly move: Axis2;
  readonly jumpPressed: boolean;
  readonly jumpHeld: boolean;
  readonly cameraYaw: number;
  readonly cameraMode: CameraMode;
}

const approachAngle = (from: number, to: number, maxStep: number) => {
  const turn = Math.atan2(Math.sin(to - from), Math.cos(to - from));
  return from + THREE.MathUtils.clamp(turn, -maxStep, maxStep);
};

/** Personnage capsule piloté par vitesse : il pousse les caisses par simple contact. */
export function createPlayer(scene: THREE.Scene, physics: Physics, start: THREE.Vector3) {
  const object = new THREE.Group();
  object.position.copy(start);
  const visual = new THREE.Group();
  const shell = new THREE.Mesh(
    new THREE.CapsuleGeometry(RADIUS, HEIGHT - 2 * RADIUS, 8, 24),
    new THREE.MeshStandardMaterial({ color: '#3fb6a8', roughness: 0.45 }),
  );
  shell.position.y = HEIGHT / 2;
  // Visière côté +Z : elle montre où regarde le personnage.
  const visor = new THREE.Mesh(
    new THREE.BoxGeometry(0.44, 0.18, 0.2),
    new THREE.MeshStandardMaterial({ color: '#10202b', roughness: 0.15, metalness: 0.6 }),
  );
  visor.position.set(0, HEIGHT - 0.42, RADIUS - 0.04);
  for (const mesh of [shell, visor]) mesh.castShadow = mesh.receiveShadow = true;
  visual.add(shell, visor);
  object.add(visual);
  scene.add(object);

  const body = physics.add({ type: 'dynamic', collider: COLLIDER, object, mass: 70, friction: 0, upright: true });

  let heading = START_HEADING;
  let previousHeading = heading;
  let grounded = false;
  let sinceGround = Infinity;
  let sinceJumpAsked = Infinity;
  let jumping = false;
  let sinceLanding = Infinity;

  return {
    body,
    get heading() {
      return heading;
    },
    get grounded() {
      return grounded;
    },
    reset() {
      body.teleport(start);
      heading = previousHeading = START_HEADING;
    },
    update(dt: number, commands: PlayerCommands, settings: PlayerSettings, onJump: () => void) {
      const { x: vx, y: vy, z: vz } = body.velocity;
      previousHeading = heading;

      const wasGrounded = grounded;
      grounded = physics.isGrounded(body) && !(jumping && vy > 0.5);
      if (grounded && !wasGrounded) sinceLanding = 0;
      if (grounded) jumping = false;
      sinceGround = grounded ? 0 : sinceGround + dt;
      sinceJumpAsked = commands.jumpPressed ? 0 : sinceJumpAsked + dt;
      sinceLanding += dt;

      const { move } = commands;
      const goal = new THREE.Vector2();
      if (commands.cameraMode === 'chase') {
        // Comme un véhicule : gauche/droite tourne, haut/bas avance ou recule.
        heading -= move.x * STEER_SPEED * dt;
        goal.set(Math.sin(heading), Math.cos(heading)).multiplyScalar(move.y * settings.speed);
      } else {
        const { cameraYaw: yaw } = commands;
        goal
          .set(move.y * Math.sin(yaw) - move.x * Math.cos(yaw), move.y * Math.cos(yaw) + move.x * Math.sin(yaw))
          .multiplyScalar(settings.speed);
        if (goal.lengthSq() > 0.01) heading = approachAngle(heading, Math.atan2(goal.x, goal.y), TURN_SPEED * dt);
      }
      const change = goal.sub(new THREE.Vector2(vx, vz));
      change.clampLength(0, settings.acceleration * (grounded ? 1 : AIR_CONTROL) * dt);

      let vertical = vy;
      if (sinceJumpAsked <= JUMP_BUFFER && sinceGround <= COYOTE_TIME && !jumping) {
        vertical = Math.sqrt(2 * Math.abs(physics.gravity) * settings.jumpHeight);
        jumping = true;
        grounded = false;
        sinceJumpAsked = sinceGround = Infinity;
        onJump();
      } else if (jumping && !commands.jumpHeld && vy > 0) {
        vertical = vy * 0.85; // relâcher tôt donne un petit saut
      }
      body.setVelocity({ x: vx + change.x, y: vertical, z: vz + change.y });
    },
    render(alpha: number) {
      visual.rotation.y = THREE.MathUtils.lerp(previousHeading, heading, alpha);
      const squash = 0.28 * (1 - ease.outElastic(sinceLanding / SQUASH_TIME));
      visual.scale.set(1 + squash * 0.6, 1 - squash, 1 + squash * 0.6);
    },
  };
}
