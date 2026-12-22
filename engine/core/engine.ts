import { NoToneMapping, PerspectiveCamera, Scene, WebGPURenderer, type ToneMapping } from 'three/webgpu';
import { detectWebGpu } from '../gpu/detect.ts';
import {
  isQualityTier,
  QUALITY_PRESETS,
  selectQualityTier,
  type GpuProfile,
  type QualitySettings,
  type QualityTier,
} from '../gpu/quality.ts';
import { FpsCounter } from '../ui/fps-counter.ts';
import { showNotice, webGpuNotice } from '../ui/notice.ts';
import { FixedLoop } from './fixed-loop.ts';

export interface GameContext {
  readonly scene: Scene;
  readonly camera: PerspectiveCamera;
  readonly quality: QualitySettings;
  readonly gpu: GpuProfile;
}

export interface Game {
  /** Un pas de simulation. `dt` est constant (1/60 s) : toute la logique va ici. */
  update(dt: number): void;
  /**
   * Prépare l'image. `alpha` dans [0, 1[ situe le rendu entre l'état simulé précédent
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
}

export interface EngineStats {
  readonly fps: number;
  readonly steps: number;
  readonly droppedMs: number;
}

export interface Engine {
  readonly quality: QualitySettings;
  readonly gpu: GpuProfile;
  readonly stats: EngineStats;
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

  const renderer = new WebGPURenderer({ device, antialias: quality.antialias });
  renderer.toneMapping = options.toneMapping ?? NoToneMapping;
  renderer.shadowMap.enabled = quality.shadowMapSize > 0;

  let stopped = false;
  const stop = () => {
    stopped = true;
    resizeObserver.disconnect();
    void renderer.setAnimationLoop(null);
  };

  const scene = new Scene();
  const camera = new PerspectiveCamera(50, 1, 0.1, 200);

  let pixelRatio = 0;
  const resize = () => {
    const { clientWidth: width, clientHeight: height } = container;
    if (width === 0 || height === 0) return;
    pixelRatio = window.devicePixelRatio;
    renderer.setPixelRatio(Math.min(pixelRatio, quality.maxPixelRatio));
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

  const game = await createGame({ scene, camera, quality, gpu });
  if (stopped) throw new Error('Accès au GPU perdu pendant le chargement.');

  const loop = new FixedLoop((dt) => game.update(dt));
  const counter = new FpsCounter(quality.tier);

  container.replaceChildren(renderer.domElement, counter.element);
  resize();
  resizeObserver.observe(container);

  await renderer.setAnimationLoop((nowMs: number) => {
    if (stopped) return;
    try {
      // Changement d'écran ou de zoom sans changement de taille du conteneur.
      if (window.devicePixelRatio !== pixelRatio) resize();
      const alpha = loop.advance(nowMs);
      game.render?.(alpha);
      renderer.render(scene, camera);
      counter.frame(nowMs);
    } catch (error) {
      stop();
      device.destroy();
      showCrash(container, error);
    }
  });

  return {
    quality,
    gpu,
    get stats() {
      return { fps: counter.fps, steps: loop.steps, droppedMs: loop.droppedMs };
    },
    async dispose() {
      if (stopped) return;
      stop();
      await renderer.dispose();
      device.destroy();
      container.replaceChildren();
    },
  };
}
