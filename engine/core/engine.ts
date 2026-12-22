import type { LevelData } from '../level/format.ts';
import type { CapturedLight } from '../lighting/capture-light.ts';
import type { Level } from '../level/level.ts';
import { loadLevel, type LoadLevelOptions } from '../level/load-level.ts';
import { Terrain, type TerrainOptions } from '../world/terrain/terrain.ts';
import { Vegetation, type VegetationOptions } from '../world/vegetation/vegetation.ts';
import { ClipRecorder, type ClipRecorderOptions } from '../capture/clip-recorder.ts';
import { AdaptiveResolution } from '../gpu/adaptive-resolution.ts';
import type { Hdri } from '../assets/load-hdri.ts';
import { Atmosphere, type AtmosphereSettings } from '../render/atmosphere.ts';
import { PostProcess, type PostProcessSettings } from '../render/post-process.ts';
import { BasicShadowMap, NoToneMapping, PCFShadowMap, PerspectiveCamera, Scene, WebGPURenderer, type ToneMapping } from 'three/webgpu';
import { detectWebGpu } from '../gpu/detect.ts';
import {
  isQualityTier,
  QUALITY_PRESETS,
  selectQualityTier,
  type GpuProfile,
  type QualitySettings,
  type QualityTier,
} from '../gpu/quality.ts';
import { AudioManager } from '../feel/audio.ts';
import { CameraRig, type CameraRigOptions } from '../feel/camera-rig.ts';
import type { Feel } from '../feel/feel.ts';
import { Hitstop } from '../feel/hitstop.ts';
import { ScreenShake } from '../feel/screen-shake.ts';
import { InputDevices, type Input, type InputOptions } from '../input/input.ts';
import { RapierPhysics, type Physics, type PhysicsOptions } from '../physics/physics.ts';
import { applyStyles } from '../ui/styles.ts';
import { DebugPanel } from '../ui/debug-panel.ts';
import { FpsCounter } from '../ui/fps-counter.ts';
import { showNotice, webGpuNotice } from '../ui/notice.ts';
import { Autoplay, countErrors, isAutoplayRequested, type AutoplayOptions } from './autoplay.ts';
import { FixedLoop } from './fixed-loop.ts';

export interface GameContext {
  readonly scene: Scene;
  readonly camera: PerspectiveCamera;
  readonly quality: QualitySettings;
  readonly gpu: GpuProfile;
  /** Calque HTML au-dessus du rendu, pour l'interface du jeu. Laisse passer les clics. */
  readonly overlay: HTMLElement;
  readonly feel: Feel;
  /**
   * Active la physique, les commandes ou la caméra. Le moteur les fait ensuite avancer
   * lui-même, au pas fixe : le jeu n'a rien à synchroniser.
   */
  createPhysics(options?: PhysicsOptions): Promise<Physics>;
  createInput<Action extends string>(options: InputOptions<Action>): Input<Action>;
  createCameraRig(options: CameraRigOptions): CameraRig;
  /** Ciel, soleil, reflets et brume, dosés selon le palier GPU. Avec un `hdri`, la photo fournit ciel et reflets. */
  createAtmosphere(settings?: Partial<AtmosphereSettings>, hdri?: Hdri): Atmosphere;
  /** Rendu cinéma à tous les paliers ; occlusion, reflets, anticrénelage temporel et halo si le GPU suit. */
  createPostProcess(settings?: Partial<PostProcessSettings>): PostProcess;
  /** Terrain généré par une graine, avec son collider si `createPhysics` a déjà été appelé. */
  createTerrain(options?: TerrainOptions): Terrain;
  /** Plantes instanciées sur un terrain, dosées selon le palier GPU. */
  createVegetation(terrain: Terrain, options: VegetationOptions): Vegetation;
  /**
   * Charge un `level.json` : ciel, terrain, végétation, objets et leurs colliders, zones de déclenchement.
   * Remplace `createAtmosphere`, `createTerrain` et `createVegetation`. Appeler `createPhysics` avant pour
   * choisir la gravité. Avec `npm run dev`, chaque enregistrement du fichier s'applique en direct.
   */
  loadLevel(source: string | LevelData, options?: LoadLevelOptions): Promise<Level>;
  /** Soleil et ciel de la scène, pour précalculer la lumière d'un décor. Réservé aux outils. */
  captureLight(): Promise<CapturedLight>;
  /** Enregistrement vidéo du rendu, avec indicateur « REC ». */
  createClipRecorder(options?: ClipRecorderOptions): ClipRecorder;
  /**
   * Séquence de démonstration jouée si l'URL contient `?auto=1` ; ignorée sinon.
   * À appeler après `createInput`. Retourne `true` si le pilote est actif.
   */
  createAutoplay<Action extends string>(options: AutoplayOptions<Action>): boolean;
}

/**
 * Ordre d'un pas : commandes, `update` du jeu, physique, zones de déclenchement, caméra.
 * Ordre d'une image : objets physiques, caméra, `render` du jeu, puis affichage.
 */
export interface Game {
  /** Un pas de simulation. `dt` est constant (1/60 s) : toute la logique va ici. */
  update(dt: number): void;
  /**
   * Prépare l'image. `alpha` dans [0, 1] situe le rendu entre l'état simulé précédent
   * et l'état courant. Ne doit jamais modifier la simulation.
   */
  render?(alpha: number): void;
}

export type GameFactory = (context: GameContext) => Game | Promise<Game>;

export interface EngineOptions {
  /** Force un palier. Sinon : paramètre d'URL `?quality=`, puis détection automatique. */
  readonly quality?: QualityTier;
  /** Compression des hautes lumières. Désactivée par défaut. */
  readonly toneMapping?: ToneMapping;
  /** `false` retire l'anticrénelage du canvas : inutile avec `createPostProcess`, qui a le sien. */
  readonly antialias?: boolean;
}

export interface EngineStats {
  readonly fps: number;
  readonly steps: number;
  readonly droppedMs: number;
  /** Pas gelés par un hitstop, compris dans `steps`. */
  readonly frozenSteps: number;
  /** Appels de dessin de la dernière image, ombres et post-traitement compris. */
  readonly drawCalls: number;
  readonly triangles: number;
  /** Part de la résolution maximale du palier, abaissée si l'image ralentit. */
  readonly resolution: number;
  /** Plantes affichées. */
  readonly instances: number;
}

export interface Engine {
  readonly quality: QualitySettings;
  readonly gpu: GpuProfile;
  readonly stats: EngineStats;
  /** Suspend la simulation et l'affichage : la dernière image reste à l'écran, le GPU est au repos. */
  pause(): void;
  resume(): void;
  /** Arrête la boucle et libère le GPU. */
  dispose(): Promise<void>;
}

declare global {
  interface Window {
    /** Exposé uniquement avec `?debug` dans l'URL (outils et `npm run verify`). */
    __ENGINE__?: Engine;
  }
}

/**
 * Démarre un jeu dans `container`. Retourne `null` si le démarrage est impossible :
 * un message explicatif est alors déjà affiché à la place du jeu.
 */
export async function startEngine(
  container: HTMLElement,
  createGame: GameFactory,
  options: EngineOptions = {},
): Promise<Engine | null> {
  const detection = await detectWebGpu();
  if (!detection.ok) {
    console.info(`WebGPU indisponible (${detection.reason})`);
    showNotice(container, webGpuNotice(detection.reason, detection.detail));
    return null;
  }

  try {
    const engine = await run(container, createGame, options, detection.device, detection.profile);
    if (new URLSearchParams(location.search).has('debug')) window.__ENGINE__ = engine;
    return engine;
  } catch (error) {
    detection.device.destroy();
    showCrash(container, error);
    return null;
  }
}

function showCrash(container: HTMLElement, error: unknown): void {
  console.error(error);
  showNotice(container, {
    title: 'Le jeu a rencontré une erreur',
    message: "L'affichage a été interrompu. Recharge la page pour relancer le jeu.",
    detail: error instanceof Error ? error.message : String(error),
  });
}

function resolveQuality(gpu: GpuProfile, forced: QualityTier | undefined): QualitySettings {
  const fromUrl = new URLSearchParams(location.search).get('quality');
  const tier = forced ?? (isQualityTier(fromUrl) ? fromUrl : selectQualityTier(gpu));
  return QUALITY_PRESETS[tier];
}

async function run(
  container: HTMLElement,
  createGame: GameFactory,
  options: EngineOptions,
  device: GPUDevice,
  gpu: GpuProfile,
): Promise<Engine> {
  const quality = resolveQuality(gpu, options.quality);

  const renderer = new WebGPURenderer({ device, antialias: options.antialias ?? quality.antialias });
  renderer.toneMapping = options.toneMapping ?? NoToneMapping;
  renderer.shadowMap.enabled = quality.shadowMapSize > 0;
  renderer.shadowMap.type = quality.softShadows ? PCFShadowMap : BasicShadowMap;

  const abort = new AbortController();
  const errorCount = isAutoplayRequested() ? countErrors(abort.signal) : () => 0;
  const audio = new AudioManager();
  const hitstop = new Hitstop();
  const shake = new ScreenShake();
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reducedMotion) shake.scale = 0.3;
  const feel: Feel = {
    hitstop: (ms) => hitstop.trigger(ms),
    screenShake: (intensity, duration) => shake.trigger(intensity, duration),
    audio,
  };
  const overlay = document.createElement('div');
  applyStyles(overlay, { position: 'absolute', inset: '0', pointerEvents: 'none' });

  let physics: RapierPhysics | null = null;
  let input: InputDevices<string> | null = null;
  let rig: CameraRig | null = null;
  let atmosphere: Atmosphere | null = null;
  let postProcess: PostProcess | null = null;
  let terrain: Terrain | null = null;
  let vegetation: Vegetation | null = null;
  let level: Level | null = null;
  let isLevelRequested = false;
  let stopWatchingLevel = () => {};
  let recorder: ClipRecorder | null = null;
  let autoplay: Autoplay<string> | null = null;
  const once = (existing: unknown, name: string) => {
    if (existing) throw new Error(`${name} ne peut être appelé qu'une fois par jeu`);
  };

  let stopped = false;
  const stop = () => {
    stopped = true;
    resizeObserver.disconnect();
    void renderer.setAnimationLoop(null);
    abort.abort();
    stopWatchingLevel();
    audio.dispose();
  };

  const scene = new Scene();
  const camera = new PerspectiveCamera(50, 1, 0.1, 200);

  let pixelRatio = 0;
  const resolution = new AdaptiveResolution();
  const resize = () => {
    const { clientWidth: width, clientHeight: height } = container;
    if (width === 0 || height === 0) return;
    pixelRatio = window.devicePixelRatio;
    renderer.setPixelRatio(Math.min(pixelRatio, quality.maxPixelRatio) * resolution.scale);
    renderer.setSize(width, height);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  };
  const resizeObserver = new ResizeObserver(resize);

  // Écouté sur le device et non via `renderer.onDeviceLost` : Three.js y ignore les pertes
  // de motif « destroyed », que le navigateur peut signaler seul. L'écran resterait noir.
  void device.lost.then((info) => {
    if (stopped) return;
    stop();
    console.warn('Accès au GPU perdu :', info.message);
    showNotice(container, {
      title: 'Affichage interrompu',
      message: "Le navigateur a perdu l'accès à la carte graphique. Recharge la page pour reprendre.",
      detail: info.message,
    });
  });

  await renderer.init();
  // Three.js bascule seul sur WebGL2 si son initialisation échoue : on refuse ce repli silencieux.
  if (!('isWebGPUBackend' in renderer.backend)) {
    throw new Error("L'initialisation du rendu WebGPU a échoué.");
  }

  const context: GameContext = {
    scene,
    camera,
    quality,
    gpu,
    overlay,
    feel,
    async createPhysics(physicsOptions) {
      once(physics, 'createPhysics');
      return (physics = await RapierPhysics.create(physicsOptions));
    },
    createInput<Action extends string>(inputOptions: InputOptions<Action>) {
      once(input, 'createInput');
      const devices = new InputDevices(container, overlay, inputOptions, abort.signal);
      input = devices as unknown as InputDevices<string>;
      return devices.state;
    },
    createCameraRig(rigOptions) {
      once(rig, 'createCameraRig');
      return (rig = new CameraRig(camera, rigOptions));
    },
    createAtmosphere(settings = {}, hdri) {
      once(atmosphere, 'createAtmosphere');
      return (atmosphere = new Atmosphere(renderer, scene, quality, settings, hdri ?? null));
    },
    async captureLight() {
      const { captureLight } = await import('../lighting/capture-light.ts');
      return captureLight(renderer, scene);
    },
    createPostProcess(settings = {}) {
      once(postProcess, 'createPostProcess');
      const sunDirection = () => atmosphere?.sunDirection ?? null;
      return (postProcess = new PostProcess({ renderer, scene, camera, quality, sunDirection, reducedMotion }, settings));
    },
    createTerrain(terrainOptions = {}) {
      once(terrain, 'createTerrain');
      terrain = new Terrain(physics, quality, terrainOptions);
      scene.add(terrain.object);
      return terrain;
    },
    createVegetation(ground, vegetationOptions) {
      once(vegetation, 'createVegetation');
      vegetation = new Vegetation(ground, quality, vegetationOptions, () => atmosphere?.sunDirection ?? null);
      scene.add(vegetation.object);
      return vegetation;
    },
    async loadLevel(source, levelOptions = {}) {
      once(isLevelRequested, 'loadLevel');
      isLevelRequested = true;
      const loaded = await loadLevel(context, async () => physics ?? context.createPhysics(), source, levelOptions);
      if (stopped) loaded.stop();
      else stopWatchingLevel = loaded.stop;
      return (level = loaded.level);
    },
    createClipRecorder(clipOptions = {}) {
      once(recorder, 'createClipRecorder');
      recorder = new ClipRecorder(renderer.domElement, audio, clipOptions, abort.signal);
      overlay.append(recorder.element);
      return recorder;
    },
    createAutoplay<Action extends string>(autoplayOptions: AutoplayOptions<Action>) {
      once(autoplay, 'createAutoplay');
      if (!input) throw new Error('createAutoplay doit être appelé après createInput');
      if (!isAutoplayRequested()) return false;
      autoplay = new Autoplay<string>(autoplayOptions as AutoplayOptions<string>, quality.tier, errorCount);
      input.state.follow(autoplay.next);
      overlay.append(autoplay.element);
      return true;
    },
  };
  const game = await Promise.resolve(createGame(context)).catch((error: unknown) => {
    stop();
    throw error;
  });
  if (stopped) throw new Error('Accès au GPU perdu pendant le chargement.');

  let frozenSteps = 0;
  let drawStats = { drawCalls: 0, triangles: 0, instances: 0 };
  const loop = new FixedLoop((dt) => {
    if (hitstop.step()) {
      frozenSteps += 1;
      return;
    }
    input?.state.step(dt);
    game.update(dt);
    physics?.step();
    level?.step();
    rig?.step(dt);
    autoplay?.afterStep({ steps: loop.steps, frozenSteps, droppedMs: loop.droppedMs, ...drawStats });
  });
  const counter = new FpsCounter(quality.tier);

  const isDebug = new URLSearchParams(location.search).has('debug') || isAutoplayRequested();
  const debug = isDebug ? new DebugPanel() : null;
  container.replaceChildren(renderer.domElement, overlay, counter.element, ...(debug ? [debug.element] : []));
  resize();
  resizeObserver.observe(container);

  const drawFrame = (nowMs: number) => {
    if (stopped) return;
    try {
      // Un rendu émulé n'a rien à y gagner ; un clip garde sa taille du début à la fin.
      if (recorder?.recording) resolution.hold();
      else if (!gpu.isFallback && resolution.frame(nowMs)) resize();
      // Changement d'écran ou de zoom sans changement de taille du conteneur.
      if (window.devicePixelRatio !== pixelRatio) resize();
      input?.poll();
      const alpha = hitstop.alpha(loop.advance(nowMs));
      physics?.interpolate(alpha);
      rig?.apply(alpha);
      game.render?.(alpha);
      vegetation?.update(camera);
      shake.during(camera, nowMs, () => {
        if (!postProcess?.render(nowMs)) renderer.render(scene, camera);
      });
      const { drawCalls, triangles } = renderer.info.render;
      drawStats = { drawCalls, triangles, instances: vegetation?.instances ?? 0 };
      counter.frame(nowMs);
      debug?.frame(nowMs, drawStats);
      autoplay?.frame(nowMs);
    } catch (error) {
      stop();
      device.destroy();
      showCrash(container, error);
    }
  };
  await renderer.setAnimationLoop(drawFrame);

  return {
    quality,
    gpu,
    get stats() {
      return { fps: counter.fps, steps: loop.steps, droppedMs: loop.droppedMs, frozenSteps, resolution: resolution.scale, ...drawStats };
    },
    pause() {
      if (!stopped) void renderer.setAnimationLoop(null);
    },
    resume() {
      if (!stopped) void renderer.setAnimationLoop(drawFrame);
    },
    async dispose() {
      if (stopped) return;
      stop();
      level?.dispose();
      postProcess?.dispose();
      vegetation?.dispose();
      terrain?.dispose();
      atmosphere?.dispose();
      await renderer.dispose();
      device.destroy();
      physics?.dispose();
      container.replaceChildren();
    },
  };
}
