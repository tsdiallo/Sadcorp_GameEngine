import { lightingSettings, loadHdri, THREE, type Atmosphere, type CapturedLight, type Collider, type Game, type GameAsset, type GameContext, type LevelData } from '@engine';
import { createEnvironment, LIGHTINGS, type LightingId } from './lighting.ts';
import { VIEWS, type ViewId } from './views.ts';

const { degToRad, clamp } = THREE.MathUtils;
const TURNTABLE_SPEED = degToRad(24); // par seconde

/** Prise de vue, en mètres et couleurs linéaires, au format lu par `tools/bake_cycles.py --camera`. */
export interface Shot {
  readonly position: readonly number[];
  readonly target: readonly number[];
  readonly fov: number;
  readonly near: number;
  readonly far: number;
  readonly floor: readonly number[];
  readonly background: readonly number[];
}

export interface SceneLight extends CapturedLight {
  /** Couleur du sol, qui renvoie la lumière vers l'objet. */
  readonly ground: readonly number[];
}

export interface Stage extends Game {
  show(asset: GameAsset): void;
  setLighting(id: LightingId): void;
  setView(id: ViewId): void;
  setTurntable(enabled: boolean): void;
  setColliderVisible(visible: boolean): void;
  /** L'objet reste immobile et la caméra tourne : une lumière précalculée ne suit pas un objet qui pivote. */
  setFixed(fixed: boolean): void;
  /** Décor dépouillé, facile à reproduire dans Cycles : objet immobile sur un sol uni, sans plateau ni brume. */
  setReference(enabled: boolean): void;
  describeShot(): Shot;
  /** Lumière de l'éclairage en cours, pour un bake. */
  captureLight(): Promise<SceneLight>;
  /** Lumière d'un niveau de jeu. Elle remplace pour de bon le ciel de la Chambre Noire : recharger la page ensuite. */
  captureLevelLight(level: LevelData, base: string): Promise<SceneLight>;
  orbit(deltaYaw: number, deltaPitch: number): void;
  zoom(factor: number): void;
}

function colliderGeometry(collider: Collider): THREE.BufferGeometry {
  if (collider.shape === 'box') {
    const { x, y, z } = collider.size;
    return new THREE.BoxGeometry(x, y, z);
  }
  const { radius, height } = collider;
  return new THREE.CapsuleGeometry(radius, height - 2 * radius, 6, 16);
}

export function createStage({ scene, camera, quality, captureLight, createAtmosphere }: GameContext): Stage {
  camera.fov = 28;

  // Décor : mis à l'échelle de l'asset, contrairement à l'asset lui-même.
  const set = new THREE.Group();
  const table = new THREE.Group();
  scene.add(set, table);

  const floorMaterial = new THREE.MeshStandardMaterial({ roughness: 1 });
  const floor = new THREE.Mesh(new THREE.CircleGeometry(60, 64), floorMaterial);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.04;
  floor.receiveShadow = true;
  set.add(floor);

  const platter = new THREE.Group();
  const disc = new THREE.Mesh(
    new THREE.CylinderGeometry(1.25, 1.25, 0.04, 96),
    new THREE.MeshStandardMaterial({ color: '#b9b9b9', roughness: 0.85 }),
  );
  disc.position.y = -0.0205; // juste sous y = 0, pour ne pas scintiller avec la base de l'asset
  disc.receiveShadow = true;
  const frontMarker = new THREE.Mesh(
    new THREE.CircleGeometry(0.07, 3, -Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: '#e0701a', roughness: 0.7 }),
  );
  frontMarker.rotation.x = -Math.PI / 2;
  frontMarker.position.set(0, 0.002, 1.14);
  platter.add(disc, frontMarker);
  table.add(platter);

  const sun = new THREE.DirectionalLight();
  scene.add(sun, sun.target);
  if (quality.shadowMapSize > 0) {
    sun.castShadow = true;
    sun.shadow.mapSize.setScalar(quality.shadowMapSize);
  }

  const environments = new Map<LightingId, THREE.DataTexture>();
  const background = new THREE.Color();
  const fog = new THREE.Fog(background);
  scene.background = background;
  scene.fog = fog;

  const colliderMaterial = new THREE.MeshBasicMaterial({ color: '#19d3ff', wireframe: true });
  let asset: GameAsset | null = null;
  let colliderMesh: THREE.Mesh | null = null;
  let colliderVisible = false;

  let radius = 1;
  let centerY = 0.5;
  let pitch = degToRad(16);
  let zoom = 1;
  let turning = true;
  let fixed = false;
  let atmosphere: Atmosphere | null = null;
  let yaw = degToRad(-38);
  let previousYaw = yaw;
  let lighting: LightingId = 'neutral';

  function placeSun(): void {
    const { elevation, azimuth, softness, color, intensity } = LIGHTINGS[lighting].sun;
    const direction = new THREE.Vector3().setFromSphericalCoords(
      radius * 5,
      degToRad(90 - elevation),
      degToRad(azimuth),
    );
    sun.color.set(color);
    sun.intensity = intensity;
    sun.target.position.set(0, centerY, 0);
    sun.position.copy(sun.target.position).add(direction);

    const { shadow } = sun;
    shadow.radius = softness;
    shadow.normalBias = radius * 0.01;
    shadow.bias = -0.0005;
    shadow.camera.left = shadow.camera.bottom = -radius * 1.8;
    shadow.camera.right = shadow.camera.top = radius * 1.8;
    shadow.camera.near = radius;
    shadow.camera.far = radius * 12;
    shadow.camera.updateProjectionMatrix();
  }

  const stage: Stage = {
    show(next) {
      asset?.dispose();
      if (colliderMesh) {
        colliderMesh.removeFromParent();
        colliderMesh.geometry.dispose();
      }
      asset = next;
      const { x, y, z } = next.dimensions;
      radius = Math.max(Math.hypot(x, y, z) / 2, 1e-4);
      centerY = y / 2;
      zoom = 1;
      set.scale.setScalar(radius);
      platter.scale.setScalar(Math.max(Math.hypot(x, z) / 2, radius * 0.4));

      colliderMesh = new THREE.Mesh(colliderGeometry(next.collider), colliderMaterial);
      const { center } = next.collider;
      colliderMesh.position.set(center.x, center.y, center.z);
      colliderMesh.visible = colliderVisible;
      table.add(next.object, colliderMesh);
      placeSun();
    },

    setLighting(id) {
      lighting = id;
      const preset = LIGHTINGS[id];
      const environment = environments.get(id) ?? createEnvironment(preset);
      environments.set(id, environment);
      scene.environment = environment;
      scene.environmentIntensity = preset.environmentIntensity;
      background.set(preset.background);
      fog.color.copy(background);
      floorMaterial.color.set(preset.floor);
      placeSun();
    },

    setView(id) {
      turning = false;
      yaw = previousYaw = degToRad(VIEWS[id].yaw);
      pitch = degToRad(VIEWS[id].pitch);
      zoom = 1;
    },

    setTurntable(enabled) {
      turning = enabled;
      previousYaw = yaw;
    },

    setColliderVisible(visible) {
      colliderVisible = visible;
      if (colliderMesh) colliderMesh.visible = visible;
    },

    setFixed(enabled) {
      fixed = enabled;
    },

    setReference(enabled) {
      fixed = enabled;
      platter.visible = !enabled;
      floor.position.y = enabled ? 0 : -0.04;
      scene.fog = enabled ? null : fog;
    },

    describeShot: () => ({
      position: camera.position.toArray(),
      target: [0, centerY, 0],
      fov: camera.fov,
      near: camera.near,
      far: camera.far,
      floor: floorMaterial.color.toArray(),
      background: background.toArray(),
    }),

    async captureLight() {
      return { ...(await captureLight()), ground: floorMaterial.color.toArray() };
    },

    async captureLevelLight(level, base) {
      const settings = lightingSettings(level);
      const { hdri } = level.lighting;
      sun.visible = false;
      if (atmosphere) atmosphere.tune(settings);
      else atmosphere = createAtmosphere(settings, hdri ? await loadHdri(new URL(hdri, new URL(base, location.href)).href) : undefined);
      return { ...(await captureLight()), ground: new THREE.Color(settings.groundColor).toArray() };
    },

    orbit(deltaYaw, deltaPitch) {
      yaw += deltaYaw;
      previousYaw = yaw;
      pitch = clamp(pitch + deltaPitch, degToRad(1), degToRad(89.9));
    },

    zoom(factor) {
      zoom = clamp(zoom * factor, 0.3, 6);
    },

    update(dt) {
      previousYaw = yaw;
      if (turning) yaw += TURNTABLE_SPEED * dt;
    },

    render(alpha) {
      const turned = THREE.MathUtils.lerp(previousYaw, yaw, alpha);
      table.rotation.y = fixed ? 0 : turned;
      const around = fixed ? -turned : 0;

      // La sphère englobante tient dans l'image, quel que soit le format de l'écran.
      const halfFov = Math.atan(Math.tan(degToRad(camera.fov / 2)) * Math.min(1, camera.aspect));
      const distance = (radius / Math.sin(halfFov)) * 1.02 * zoom;
      camera.position.setFromSphericalCoords(distance, Math.PI / 2 - pitch, around).setY(centerY + Math.sin(pitch) * distance);
      camera.lookAt(0, centerY, 0);
      camera.near = distance / 100;
      camera.far = distance * 40;
      camera.updateProjectionMatrix();
      fog.near = distance * 1.3;
      fog.far = distance * 4;
    },
  };

  stage.setLighting(lighting);
  return stage;
}
