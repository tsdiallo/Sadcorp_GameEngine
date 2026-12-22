import { applySurfaces, createSteppePlants, loadAsset, loadHdri, THREE, type SurfaceOptions, type CameraMode, type Game, type GameContext, type PhysicsBody } from '@engine';
import { createCar } from './car.ts';
import { config } from './config.ts';
import { createDecor } from './decor.ts';
import { createHud, type DemoAction } from './hud.ts';
import { START, TRACK_PATH } from './track.ts';

const CRATE = 1.02; // m entre deux caisses empilées
/** Caisses au bord de la piste, sur la trajectoire du pilote automatique. x, étage, z, rotation. */
const CRATES: readonly (readonly [x: number, level: number, z: number, turn: number])[] = [
  [START.x + 2.6, 0, 26, 0.1],
  [START.x + 3.9, 0, 26.2, -0.15],
  [START.x + 3.2, 1, 26.1, 0.35],
  [START.x + 5.2, 0, 27.4, 0.5],
  [START.x + 3.4, 0, 28.6, -0.3],
];
const CRATE_WOOD: SurfaceOptions = { surface: 'wood', size: 0.9, relief: 0.8, wear: 0.15, cavity: 0.5 };
const CRATE_PARTS: Readonly<Record<string, SurfaceOptions>> = {
  Bois: CRATE_WOOD,
  Acier: { surface: 'metal', size: 0.5, wear: 0.2, cavity: 0.2 },
  'Peinture orange': { surface: 'grain', size: 0.25, relief: 0.5, wear: 0.15, cavity: 0.1 },
};
const MODES: readonly CameraMode[] = ['tps', 'topdown', 'chase'];
const IMPACT_PAUSE = 0.5; // s : un carambolage ne doit pas enchaîner les arrêts sur image
const AUTO_ALIGN = 1.2; // s sans regarder avant que la vue libre revienne derrière la voiture

const turnBetween = (from: number, to: number) => Math.atan2(Math.sin(to - from), Math.cos(to - from));

/** Scène vitrine du moteur : voiture de rallye, soleil rasant, pilote automatique et clip vidéo. */
export async function createDemoScene(context: GameContext): Promise<Game> {
  const { scene, feel, overlay, quality } = context;
  const [physics, carAsset, crateAsset, hdri] = await Promise.all([
    context.createPhysics(),
    loadAsset('./assets/rally-car.glb'),
    loadAsset('./assets/crate.glb'),
    loadHdri('./hdri/quarry_01_1k.hdr'),
  ]);

  applySurfaces(crateAsset.object, CRATE_PARTS, CRATE_WOOD, quality.tier !== 'low');

  const input = context.createInput<DemoAction>({
    actions: {
      handbrake: { codes: ['Space'], pad: [0], touch: 'Frein' },
      gas: { pad: [7] },
      brake: { pad: [6] },
      tps: { codes: ['Digit1', 'Numpad1'] },
      topdown: { codes: ['Digit2', 'Numpad2'] },
      chase: { codes: ['Digit3', 'Numpad3'] },
      clip: { letter: 'c' },
      mute: { letter: 'm' },
      reset: { letter: 'r', pad: [9] },
    },
  });
  const hud = createHud(overlay, input);
  const recorder = context.createClipRecorder({ name: 'sandbox-demo', maxSeconds: 10 });
  const atmosphere = context.createAtmosphere(config.current.atmosphere, hdri);
  const image = context.createPostProcess(config.current.image);

  const terrain = context.createTerrain({ settings: config.current.terrain, path: TRACK_PATH });
  const decor = createDecor(context, physics, terrain);
  const vegetation = context.createVegetation(terrain, { species: createSteppePlants(), clearings: decor.clearings });
  const car = createCar(context, physics, terrain, carAsset);
  const { vehicle } = car;

  const findCrateHomes = () =>
    CRATES.map(([x, level, z, turn]) => ({
      position: new THREE.Vector3(x, terrain.height(x, z) + 0.03 + level * CRATE, z),
      rotation: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), turn),
    }));
  const crates: PhysicsBody[] = findCrateHomes().map(({ position, rotation }, index) => {
    const object = index === 0 ? crateAsset.object : crateAsset.object.clone(true);
    object.position.copy(position);
    object.quaternion.copy(rotation);
    scene.add(object);
    return physics.add({ type: 'dynamic', collider: crateAsset.collider, object, mass: 25 });
  });

  let sinceImpact = Infinity;
  const thud = (speed: number) => {
    const strength = Math.min(1, speed / 14);
    feel.audio.tone({ frequency: 90 + 60 * strength, endFrequency: 40, durationMs: 160, type: 'triangle', volume: strength });
  };
  for (const crate of crates) crate.onImpact(({ speed }) => speed > 2 && thud(speed));
  vehicle.body.onImpact(({ speed }) => {
    const { minSpeed, hitstopMs, shakeIntensity, shakeMs } = config.current.impact;
    if (speed < minSpeed || sinceImpact < IMPACT_PAUSE) return;
    sinceImpact = 0;
    thud(speed);
    feel.hitstop(hitstopMs);
    feel.screenShake(shakeIntensity * Math.min(1, speed / 20), shakeMs);
  });

  const rig = context.createCameraRig({
    mode: config.current.camera.mode,
    target: () => ({ position: vehicle.body.position, velocity: vehicle.body.velocity, heading: vehicle.heading }),
    obstacle: (origin, direction, max) => physics.raycast(origin, direction, max, { fixedOnly: true })?.distance ?? null,
  });
  // Virages francs : la vue rejoint la voiture sans la perdre en dérapage.
  rig.tune('chase', { height: 1.05, turnHz: 1.1, lookAhead: 0.03 });
  rig.tune('tps', { height: 1.05 });
  rig.tune('topdown', { lookAhead: 0.35 });

  const reset = () => {
    car.reset();
    decor.reset();
    findCrateHomes().forEach(({ position, rotation }, i) => crates[i]!.teleport(position, rotation));
    rig.snap();
  };

  let configuredMode = config.current.camera.mode;
  config.watch(({ physics: { gravity }, car: tuning, camera, atmosphere: sky, image: look, dust, audio, ...world }) => {
    // Le relief a changé : tout ce qui était posé dessus repart de sa place.
    if (terrain.tune(world.terrain)) {
      decor.settle();
      reset();
    }
    const { seed, grassColor: groundColor } = world.terrain;
    vegetation.tune({ ...world.vegetation, seed, groundColor });
    physics.gravity = gravity;
    car.tune(tuning, dust.color);
    for (const mode of MODES) rig.tune(mode, camera[mode]);
    // Changer un autre réglage ne doit pas annuler la vue choisie au clavier.
    if (camera.mode !== configuredMode) rig.mode = configuredMode = camera.mode;
    atmosphere.tune(sky);
    image.tune(look);
    feel.audio.volume = audio.volume;
  });

  // Cinq secondes : accélération, choc dans les caisses, virage, dérapage au frein à main.
  context.createAutoplay<DemoAction>({
    seconds: 5,
    passthrough: ['clip', 'mute'],
    cues: [
      { at: 0, press: ['chase'], move: { x: 0, y: 1 } },
      { at: 2.25, move: { x: -0.25, y: 1 } },
      { at: 2.75, move: { x: 0.5, y: 1 } },
      { at: 3.1, move: { x: 0, y: 1 } },
      { at: 4.3, move: { x: 0.7, y: 0.8 }, hold: ['handbrake'] },
      { at: 4.65, move: { x: -0.4, y: 1 } },
    ],
    state: () => {
      const { x, y, z } = vehicle.body.position;
      return { x, y, z, heading: vehicle.heading, speed: vehicle.speed };
    },
  });

  let sinceLook = Infinity;
  const align = (dt: number) => {
    const isLooking = input.look.x !== 0 || input.look.y !== 0;
    sinceLook = isLooking ? 0 : sinceLook + dt;
    if (rig.mode !== 'tps' || sinceLook < AUTO_ALIGN || Math.abs(vehicle.speed) < 3) return;
    rig.look(-turnBetween(rig.yaw, vehicle.heading) * 2.2 * dt, 0);
  };

  if (new URLSearchParams(location.search).has('debug')) {
    // Lu par `npm run verify` et pratique dans la console.
    Object.assign(window, { __SANDBOX__: { vehicle, image, crates, posts: decor.posts, rig, physics, terrain, vegetation, input, recorder, config, audio: feel.audio } });
  }

  return {
    update(dt) {
      sinceImpact += dt;
      for (const mode of MODES) if (input.wasPressed(mode)) rig.mode = mode;
      if (input.wasPressed('mute')) feel.audio.muted = !feel.audio.muted;
      if (input.wasPressed('clip')) recorder.toggle();
      if (input.wasPressed('reset') || vehicle.body.position.y < -20) reset();
      const { sensitivity } = config.current.camera;
      rig.look(input.look.x * sensitivity, input.look.y * sensitivity);
      align(dt);

      const throttle = input.move.y + Number(input.isDown('gas')) - Number(input.isDown('brake'));
      car.update(dt, { throttle, steer: input.move.x, handbrake: input.isDown('handbrake') }, config.current.dust.opacity);
      hud.show({ mode: rig.mode, muted: feel.audio.muted, recording: recorder.recording, speed: vehicle.speed });
    },
    render: (alpha) => car.render(alpha),
  };
}
