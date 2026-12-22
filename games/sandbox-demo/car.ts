import {
  applySurfaces,
  keepScreenData,
  Puffs,
  THREE,
  TSL,
  type GameAsset,
  type GameContext,
  type Physics,
  type SurfaceOptions,
  type Terrain,
  type Vehicle,
  type VehicleControls,
  type VehicleTuning,
  type VehicleWheel,
} from '@engine';
import { START } from './track.ts';

const WHEELS = [
  { name: 'Roue_AVG', isFront: true },
  { name: 'Roue_AVD', isFront: true },
  { name: 'Roue_ARG', isFront: false },
  { name: 'Roue_ARD', isFront: false },
] as const;
const MASS = 1100; // kg
const FLIP_DELAY = 1.5; // s sur le toit avant d'être remise sur ses roues
const DUST = '#a5714b';
/** Matière de chaque pièce du modèle, repérée par le nom de son matériau. La piste salit le bas de caisse. */
const PARTS: Readonly<Record<string, SurfaceOptions>> = {
  Carrosserie: { surface: 'grain', size: 0.5, relief: 0.12, wear: 0.06, cavity: 0, clearcoat: 1, dust: { height: 0.62, amount: 0.9, color: DUST } },
  Vitres: { surface: 'metal', size: 0.7, relief: 0.08, wear: 0.05, cavity: 0 },
  Plastique: { surface: 'grain', size: 0.18, wear: 0.14, dust: { height: 0.5, amount: 0.6, color: DUST } },
  'Accent orange': { surface: 'grain', size: 0.3, relief: 0.3, wear: 0.1, cavity: 0.1, dust: { height: 0.55, amount: 0.8, color: DUST } },
  Acier: { surface: 'metal', size: 0.3, wear: 0.2, cavity: 0.2 },
  Phares: { surface: 'metal', size: 0.4, relief: 0.1, wear: 0.05, cavity: 0 },
  Feux: { surface: 'metal', size: 0.4, relief: 0.1, wear: 0.05, cavity: 0 },
  Pneu: { surface: 'grain', size: 0.09, relief: 1.6, wear: 0.1, dust: { height: 9, amount: 0.35, color: DUST } },
  Jante: { surface: 'metal', size: 0.4, wear: 0.15, cavity: 0.2, dust: { height: 9, amount: 0.22, color: DUST } },
};
const NO_TURN = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);

/** Retrouve les roues du `.glb` par leur nom ; leur place et leur rayon viennent du modèle. */
function findWheels(object: THREE.Object3D): VehicleWheel[] {
  object.updateWorldMatrix(true, true);
  return WHEELS.map(({ name, isFront }) => {
    const wheel = object.getObjectByName(name);
    if (!wheel) throw new Error(`Le modèle de voiture n'a pas de roue nommée « ${name} »`);
    const size = new THREE.Box3().setFromObject(wheel).getSize(new THREE.Vector3());
    const position = object.worldToLocal(wheel.getWorldPosition(new THREE.Vector3()));
    return { position, radius: size.y / 2, object: wheel, steers: isFront, powered: true, handbrake: !isFront };
  });
}

/** Assombrit le sol sous la caisse, là où le ciel n'éclaire pas : la voiture reste posée, même à l'ombre. */
function createContactShadow(width: number, length: number): THREE.Mesh {
  const { float, smoothstep, uv } = TSL;
  const material = new THREE.MeshBasicNodeMaterial({ color: '#1a0f08', transparent: true, depthWrite: false });
  const edge = uv().sub(0.5).abs().mul(2);
  material.opacityNode = smoothstep(1, 0.35, edge.x).mul(smoothstep(1, 0.6, edge.y)).mul(float(0.6));
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(width * 1.25, length * 1.12).rotateX(-Math.PI / 2), material);
  keepScreenData(material);
  shadow.position.y = 0.045;
  shadow.renderOrder = -1;
  return shadow;
}

export interface Car {
  readonly vehicle: Vehicle;
  update(dt: number, controls: VehicleControls, dustOpacity: number): void;
  render(alpha: number): void;
  tune(tuning: Partial<VehicleTuning>, dustColor: string): void;
  reset(): void;
}

export function createCar({ scene, quality }: GameContext, physics: Physics, terrain: Terrain, asset: GameAsset): Car {
  const { object, dimensions } = asset;
  const wheels = findWheels(object);
  const startPosition = () => new THREE.Vector3(START.x, terrain.height(START.x, START.z) + 0.05, START.z);
  object.position.copy(startPosition());
  const materials = applySurfaces(object, PARTS, PARTS.Plastique!, quality.tier !== 'low');
  object.add(createContactShadow(dimensions.x, dimensions.z));
  scene.add(object);

  // Caisse plus haute que les roues : elles seules touchent le sol, sauf en cas de choc.
  const clearance = 0.36;
  const body = physics.add({
    type: 'dynamic',
    object,
    mass: MASS,
    friction: 0.25,
    centerOfMass: { x: 0, y: 0.36, z: 0.05 },
    collider: {
      shape: 'box',
      center: { x: 0, y: clearance + 0.46, z: 0 },
      size: { x: dimensions.x * 0.9, y: 0.92, z: dimensions.z * 0.96 },
    },
  });
  const vehicle = physics.addVehicle({ body, wheels });

  const headlights = materials.get('Phares');
  const tailLights = materials.get('Feux');
  if (headlights) headlights.emissiveIntensity = 1.6;

  const dust = new Puffs({ capacity: 90, color: '#c99b6c' });
  scene.add(dust.object);
  let dustDebt = 0;
  let puffIndex = 0;
  let flippedFor = 0;
  const roof = new THREE.Vector3();

  const emitDust = (dt: number, opacity: number) => {
    const effort = Math.min(1, Math.abs(vehicle.speed) / 22) + Math.min(1.2, vehicle.slip / 5);
    dustDebt = Math.min(3, dustDebt + effort * 34 * dt);
    for (; dustDebt >= 1; dustDebt -= 1) {
      puffIndex += 1;
      const contact = vehicle.contact(2 + (puffIndex % 2));
      if (!contact) continue;
      // Variation reproductible, sans Math.random : deux passages donnent la même image.
      const vary = ((puffIndex * 0.618) % 1) - 0.5;
      const { x, z } = body.velocity;
      dust.emit({
        position: { x: contact.x, y: contact.y + 0.12, z: contact.z },
        velocity: { x: x * 0.22 + vary * 1.6, y: 0.7 + vary * 0.6, z: z * 0.22 - vary * 1.6 },
        size: 0.55 + 0.35 * effort,
        life: 1.1 + 0.6 * (vary + 0.5),
        opacity: opacity * Math.min(1, effort),
      });
    }
  };

  const place = (position: THREE.Vector3, rotation: THREE.Quaternion) => {
    body.teleport(position, rotation);
    vehicle.reset();
    flippedFor = 0;
  };

  return {
    vehicle,
    update(dt, controls, dustOpacity) {
      vehicle.drive(controls);
      dust.update(dt);
      emitDust(dt, dustOpacity);
      roof.copy(UP).applyQuaternion(body.rotation);
      flippedFor = roof.y < 0.3 && vehicle.wheelsOnGround < 2 ? flippedFor + dt : 0;
      if (flippedFor > FLIP_DELAY) {
        const { x, z } = body.position;
        const turn = new THREE.Quaternion().setFromAxisAngle(UP, vehicle.heading);
        place(new THREE.Vector3(x, terrain.height(x, z) + 0.6, z), turn);
      }
    },
    render(alpha) {
      dust.render(alpha);
      if (tailLights) tailLights.emissiveIntensity = vehicle.isBraking ? 3.2 : 0.5;
    },
    tune(tuning, dustColor) {
      vehicle.tune(tuning);
      dust.color = dustColor;
    },
    reset: () => place(startPosition(), NO_TURN),
  };
}
