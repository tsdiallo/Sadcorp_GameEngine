import { loadAsset, THREE, type CameraMode, type Game, type GameContext, type PhysicsBody } from '@engine';
import { config } from './config.ts';
import { createHud, type SandboxAction } from './hud.ts';
import { createPlayer } from './player.ts';

const ARENA = 40; // m
const PLAYER_START = new THREE.Vector3(0, 0.02, 5);
const CRATES: readonly (readonly [x: number, y: number, z: number, turn: number])[] = [
  [0.1, 5, -0.05, 0.3], // tombe sur la pile : preuve de gravité et de collision
  [0, 0, 0, 0],
  [-1.3, 0, 0.2, 0.15],
  [1.4, 0, -0.2, -0.2],
  [-3.4, 0, 2.6, 0.5],
  [3.8, 0, 2, -0.4],
];
const MODES: readonly CameraMode[] = ['tps', 'topdown', 'chase'];
const TRACE_STEPS = 180;

/** Terrain d'essai du moteur : physique, ressenti, caméras, commandes et réglages à chaud. */
export async function createSandboxScene(context: GameContext): Promise<Game> {
  const { scene, feel, overlay, quality } = context;
  const [physics, crateAsset] = await Promise.all([context.createPhysics(), loadAsset('./assets/crate.glb')]);

  const input = context.createInput<SandboxAction>({
    actions: {
      jump: { codes: ['Space'], pad: [0], touch: 'Saut' },
      shock: { codes: ['KeyF'], pad: [2], touch: 'Choc' },
      tps: { codes: ['Digit1', 'Numpad1'] },
      topdown: { codes: ['Digit2', 'Numpad2'] },
      chase: { codes: ['Digit3', 'Numpad3'] },
      mute: { letter: 'm' },
      reset: { letter: 'r', pad: [9] },
    },
  });
  const hud = createHud(overlay, input);

  // Décor
  const background = new THREE.Color();
  scene.background = background;
  const fog = new THREE.Fog(background, 18, 46);
  scene.fog = fog;
  const sky = new THREE.HemisphereLight('#ffffff', '#3a2f28');
  const sun = new THREE.DirectionalLight();
  sun.position.set(5, 8, 4);
  if (quality.shadowMapSize > 0) {
    sun.castShadow = true;
    sun.shadow.mapSize.setScalar(quality.shadowMapSize);
    sun.shadow.normalBias = 0.03;
    const { camera } = sun.shadow;
    camera.left = camera.bottom = -9;
    camera.right = camera.top = 9;
    camera.far = 30;
  }
  scene.add(sky, sun, sun.target);

  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(ARENA, ARENA),
    new THREE.MeshStandardMaterial({ color: '#4d5a70', roughness: 0.95 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  const grid = new THREE.GridHelper(ARENA, ARENA, '#8b9bb8', '#66748f');
  grid.position.y = 0.01;
  scene.add(ground, grid);
  physics.add({
    type: 'fixed',
    collider: { shape: 'box', center: { x: 0, y: -0.5, z: 0 }, size: { x: ARENA, y: 1, z: ARENA } },
  });

  const addBlock = (size: THREE.Vector3, position: THREE.Vector3, tilt = 0) => {
    const block = new THREE.Mesh(
      new THREE.BoxGeometry(size.x, size.y, size.z).translate(0, size.y / 2, 0),
      new THREE.MeshStandardMaterial({ color: '#7c8aa5', roughness: 0.9 }),
    );
    block.position.copy(position);
    block.rotation.x = tilt;
    block.castShadow = block.receiveShadow = true;
    scene.add(block);
    physics.add({ type: 'fixed', object: block, collider: { shape: 'box', center: { x: 0, y: size.y / 2, z: 0 }, size } });
  };
  addBlock(new THREE.Vector3(8, 2.4, 0.5), new THREE.Vector3(0, 0, -6)); // mur
  addBlock(new THREE.Vector3(3, 0.3, 6), new THREE.Vector3(7, 0.5, -1), 0.3); // rampe

  const beacon = new THREE.Mesh(
    new THREE.TorusKnotGeometry(0.8, 0.28, 128, 20),
    new THREE.MeshStandardMaterial({ color: '#ff9f43', roughness: 0.35, metalness: 0.1 }),
  );
  beacon.position.set(-5, 2, -2.5);
  beacon.castShadow = true;
  scene.add(beacon);

  // Corps dynamiques
  const crates: PhysicsBody[] = CRATES.map(([x, y, z, turn], index) => {
    const object = index === 0 ? crateAsset.object : crateAsset.object.clone(true);
    object.position.set(x, y, z);
    object.rotation.y = turn;
    scene.add(object);
    return physics.add({ type: 'dynamic', collider: crateAsset.collider, object, mass: 25 });
  });
  const player = createPlayer(scene, physics, PLAYER_START);

  const thud = (speed: number) => {
    if (speed < 2) return;
    const strength = Math.min(1, speed / 12);
    feel.audio.tone({ frequency: 90 + 60 * strength, endFrequency: 40, durationMs: 140, type: 'triangle', volume: strength });
  };
  for (const crate of crates) crate.onImpact(({ speed }) => thud(speed));
  player.body.onImpact(({ speed }) => {
    thud(speed);
    if (speed > 9) feel.screenShake(Math.min(0.5, speed / 40), 200);
  });

  const rig = context.createCameraRig({
    mode: config.current.camera.mode,
    target: () => ({ position: player.body.position, velocity: player.body.velocity, heading: player.heading }),
    obstacle: (origin, direction, max) => physics.raycast(origin, direction, max, { fixedOnly: true })?.distance ?? null,
  });

  let configuredMode = config.current.camera.mode;
  config.watch(({ physics: { gravity }, camera, lighting, audio }) => {
    physics.gravity = gravity;
    for (const mode of MODES) rig.tune(mode, camera[mode]);
    // Changer un autre réglage ne doit pas annuler la vue choisie au clavier.
    if (camera.mode !== configuredMode) rig.mode = configuredMode = camera.mode;
    background.set(lighting.background);
    fog.color.copy(background);
    sky.color.set(lighting.skyColor);
    sky.intensity = lighting.skyIntensity;
    sun.color.set(lighting.sunColor);
    sun.intensity = lighting.sunIntensity;
    feel.audio.volume = audio.volume;
  });

  const shock = () => {
    const { force, radius, hitstopMs, shakeIntensity, shakeMs } = config.current.shock;
    feel.hitstop(hitstopMs);
    feel.screenShake(shakeIntensity, shakeMs);
    feel.audio.tone({ frequency: 220, endFrequency: 45, durationMs: 260, type: 'sawtooth', volume: 0.6 });
    for (const crate of crates) {
      const away = new THREE.Vector3().subVectors(crate.position, player.body.position);
      const distance = away.length();
      if (distance > radius) continue;
      const push = force * 25 * (1 - distance / radius); // 25 kg : `force` est donc une vitesse en m/s
      away.setY(0).normalize().setY(0.6).normalize().multiplyScalar(push);
      crate.applyImpulse(away);
    }
  };
  const reset = () => {
    player.reset();
    crates.forEach((crate, index) => {
      const [x, y, z] = CRATES[index]!;
      crate.teleport({ x, y, z });
    });
    rig.snap();
  };

  // État simulé du décor, séparé des objets 3D : le rendu interpole entre les deux derniers pas.
  let time = 0;
  let previousTime = 0;
  const trace: number[] = [];

  if (new URLSearchParams(location.search).has('debug')) {
    // Lu par `npm run verify` et pratique dans la console.
    Object.assign(window, { __SANDBOX__: { player, crates, rig, physics, input, config, audio: feel.audio, trace } });
  }

  return {
    update(dt) {
      previousTime = time;
      time += dt;
      const falling = crates[0]!.position;
      if (trace.length < TRACE_STEPS * 3) trace.push(falling.x, falling.y, falling.z);

      for (const mode of MODES) if (input.wasPressed(mode)) rig.mode = mode;
      if (input.wasPressed('mute')) feel.audio.muted = !feel.audio.muted;
      if (input.wasPressed('reset') || player.body.position.y < -15) reset();
      const { sensitivity } = config.current.camera;
      rig.look(input.look.x * sensitivity, input.look.y * sensitivity);

      player.update(
        dt,
        {
          move: input.move,
          jumpPressed: input.wasPressed('jump'),
          jumpHeld: input.isDown('jump'),
          cameraYaw: rig.yaw,
          cameraMode: rig.mode,
        },
        config.current.player,
        () => feel.audio.tone({ frequency: 260, endFrequency: 520, durationMs: 120, type: 'square', volume: 0.2 }),
      );
      if (input.wasPressed('shock')) shock();
      hud.show(rig.mode, feel.audio.muted);
    },
    render(alpha) {
      const t = THREE.MathUtils.lerp(previousTime, time, alpha);
      beacon.rotation.set(t * 0.4, t * 0.8, 0);
      player.render(alpha);
      // Le soleil suit le joueur : ses ombres restent nettes partout dans l'arène.
      sun.target.position.copy(player.body.object!.position);
      sun.position.copy(sun.target.position).add({ x: 5, y: 8, z: 4 });
    },
  };
}
