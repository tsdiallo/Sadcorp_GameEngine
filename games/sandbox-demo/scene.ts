import { loadAsset, THREE, type Game, type GameContext } from '@engine';

const SPIN_SPEED = 0.8; // rad/s
const BOB_SPEED = 1.6; // rad/s
const BOB_HEIGHT = 0.25;
const REST_HEIGHT = 1.7;

/** Scène test : un sol, une forme animée, une caisse chargée en .glb, un éclairage ciel + soleil. */
export async function createSandboxScene({ scene, camera, quality }: GameContext): Promise<Game> {
  const background = new THREE.Color('#1b2333');
  scene.background = background;
  scene.fog = new THREE.Fog(background, 14, 38);

  camera.position.set(4.5, 3.6, 7);
  camera.lookAt(0, 1.3, 0);

  scene.add(new THREE.HemisphereLight('#a9c4ff', '#3a2f28', 1.4));

  const sun = new THREE.DirectionalLight('#ffe2b8', 3.2);
  sun.position.set(5, 8, 4);
  if (quality.shadowMapSize > 0) {
    sun.castShadow = true;
    sun.shadow.mapSize.setScalar(quality.shadowMapSize);
    sun.shadow.normalBias = 0.03;
    const { camera: shadowCamera } = sun.shadow;
    shadowCamera.left = shadowCamera.bottom = -5;
    shadowCamera.right = shadowCamera.top = 5;
    shadowCamera.far = 25;
  }
  scene.add(sun);

  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(40, 64),
    new THREE.MeshStandardMaterial({ color: '#4d5a70', roughness: 0.95 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  const grid = new THREE.GridHelper(40, 40, '#8b9bb8', '#66748f');
  grid.position.y = 0.01;
  scene.add(grid);

  const shape = new THREE.Mesh(
    new THREE.TorusKnotGeometry(0.8, 0.28, 160, 24),
    new THREE.MeshStandardMaterial({ color: '#ff9f43', roughness: 0.35, metalness: 0.1 }),
  );
  shape.castShadow = true;
  shape.receiveShadow = true;
  scene.add(shape);

  const crate = await loadAsset('./assets/crate.glb');
  crate.object.position.set(-2.2, 0, 0.6);
  crate.object.rotation.y = 0.5;
  scene.add(crate.object);

  // État simulé, séparé des objets 3D : le rendu interpole entre les deux derniers pas.
  let time = 0;
  let previousTime = 0;

  return {
    update(dt) {
      previousTime = time;
      time += dt;
    },
    render(alpha) {
      const t = THREE.MathUtils.lerp(previousTime, time, alpha);
      shape.rotation.set(t * SPIN_SPEED * 0.5, t * SPIN_SPEED, 0);
      shape.position.y = REST_HEIGHT + Math.sin(t * BOB_SPEED) * BOB_HEIGHT;
    },
  };
}
