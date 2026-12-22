import type { Axis2, ScriptedFrame } from '../input/input-state.ts';
import { applyStyles, FONT } from '../ui/styles.ts';
import { SIMULATION_HZ } from './fixed-loop.ts';

/** Commandes tenues à partir de `at`, jusqu'à la séquence suivante. */
export interface AutoplayCue<Action extends string> {
  /** En secondes depuis le début. */
  readonly at: number;
  readonly move?: Axis2;
  readonly look?: Axis2;
  /** Actions maintenues. */
  readonly hold?: readonly Action[];
  /** Actions pressées une fois, au début de la séquence. */
  readonly press?: readonly Action[];
}

export interface AutoplayOptions<Action extends string> {
  readonly seconds: number;
  readonly cues: readonly AutoplayCue<Action>[];
  /** Actions que le joueur garde pendant la démonstration, par exemple l'enregistrement d'un clip. */
  readonly passthrough?: readonly Action[];
  /** Valeurs du jeu à joindre au résumé : elles prouvent que deux passages sont identiques. */
  readonly state?: () => Readonly<Record<string, number>>;
}

export interface AutoplaySummary {
  readonly done: true;
  readonly tier: string;
  readonly medianFps: number;
  /** FPS des 5 % d'images les plus lentes. */
  readonly lowFps: number;
  readonly frames: number;
  readonly steps: number;
  readonly frozenSteps: number;
  readonly droppedMs: number;
  readonly consoleErrors: number;
  /** Plantes affichées et appels de dessin de la dernière image. */
  readonly instances: number;
  readonly drawCalls: number;
  readonly state: Readonly<Record<string, number>>;
}

interface StepStats {
  readonly steps: number;
  readonly frozenSteps: number;
  readonly droppedMs: number;
  readonly instances: number;
  readonly drawCalls: number;
}

declare global {
  interface Window {
    /** Rempli à la fin du pilote automatique (`?auto=1`). */
    __AUTOPLAY__?: AutoplaySummary;
  }
}

export const isAutoplayRequested = () => new URLSearchParams(location.search).get('auto') === '1';

/** Compte les erreurs de la page : `console.error`, exceptions et promesses rejetées. */
export function countErrors(signal: AbortSignal): () => number {
  let count = 0;
  const native = console.error;
  console.error = (...values: unknown[]) => {
    count += 1;
    native.apply(console, values);
  };
  signal.addEventListener('abort', () => {
    console.error = native;
  });
  // `capture` : une image ou un script introuvable ne remonte pas jusqu'à `window`.
  window.addEventListener('error', () => (count += 1), { signal, capture: true });
  window.addEventListener('unhandledrejection', () => (count += 1), { signal });
  return () => count;
}

const quantile = (sorted: readonly number[], q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0;
const round = (value: number, digits: number) => Number(value.toFixed(digits));

/** FPS médian et FPS des 5 % d'images les plus lentes, à partir des durées en ms. */
export function frameStats(durations: readonly number[]): { medianFps: number; lowFps: number } {
  const sorted = [...durations].filter((ms) => ms > 0).sort((a, b) => a - b);
  if (sorted.length === 0) return { medianFps: 0, lowFps: 0 };
  return { medianFps: round(1000 / quantile(sorted, 0.5), 1), lowFps: round(1000 / quantile(sorted, 0.95), 1) };
}

/** Découpe la séquence en pas fixes : le même pas reçoit toujours les mêmes commandes. */
export function scriptFrames<Action extends string>(
  cues: readonly AutoplayCue<Action>[],
  passthrough: readonly Action[] = [],
): (step: number) => ScriptedFrame<Action> {
  const sorted = cues.map((cue) => ({ ...cue, step: Math.round(cue.at * SIMULATION_HZ) })).sort((a, b) => a.step - b.step);
  return (step) => {
    const cue = sorted.findLast((candidate) => candidate.step <= step);
    return {
      move: cue?.move ?? { x: 0, y: 0 },
      look: cue?.look ?? { x: 0, y: 0 },
      hold: cue?.hold ?? [],
      press: cue && cue.step === step ? (cue.press ?? []) : [],
      passthrough,
    };
  };
}

/** Pilote automatique : joue la séquence, mesure les images, puis publie le résumé. */
export class Autoplay<Action extends string> {
  readonly element = document.createElement('div');
  readonly #total: number;
  readonly #frameAt: (step: number) => ScriptedFrame<Action>;
  readonly #options: AutoplayOptions<Action>;
  readonly #tier: string;
  readonly #errors: () => number;
  readonly #durations: number[] = [];
  #step = 0;
  #lastMs: number | null = null;
  #start: StepStats | null = null;
  #done = false;

  /** @internal Utiliser `context.createAutoplay`. */
  constructor(options: AutoplayOptions<Action>, tier: string, errors: () => number) {
    this.#options = options;
    this.#total = Math.round(options.seconds * SIMULATION_HZ);
    this.#frameAt = scriptFrames(options.cues, options.passthrough);
    this.#tier = tier;
    this.#errors = errors;
    this.element.dataset.engineAutoplay = 'running';
    this.element.setAttribute('role', 'status');
    applyStyles(this.element, {
      position: 'absolute',
      left: '50%',
      top: 'calc(136px + env(safe-area-inset-top))',
      transform: 'translateX(-50%)',
      padding: '4px 12px',
      borderRadius: '8px',
      background: 'rgb(10 14 22 / 78%)',
      color: '#fff',
      font: FONT,
      fontSize: '13px',
      textAlign: 'center',
      whiteSpace: 'pre',
    });
    this.element.textContent = 'Pilote automatique';
  }

  /** Commandes du pas suivant, ou `null` une fois la séquence finie. */
  readonly next = (): ScriptedFrame<Action> | null => {
    if (this.#step >= this.#total) return null;
    const frame = this.#frameAt(this.#step);
    this.#step += 1;
    return frame;
  };

  /** @internal Après chaque pas simulé. L'état est donc lu exactement au dernier pas de la séquence. */
  afterStep(stats: StepStats): void {
    this.#start ??= { ...stats, steps: stats.steps - 1 };
    if (this.#done || this.#step < this.#total) return;
    this.#done = true;
    const summary: AutoplaySummary = {
      done: true,
      tier: this.#tier,
      ...frameStats(this.#durations),
      frames: this.#durations.length,
      steps: stats.steps - this.#start.steps,
      frozenSteps: stats.frozenSteps - this.#start.frozenSteps,
      droppedMs: Math.round(stats.droppedMs - this.#start.droppedMs),
      consoleErrors: this.#errors(),
      instances: stats.instances,
      drawCalls: stats.drawCalls,
      state: this.#options.state?.() ?? {},
    };
    window.__AUTOPLAY__ = summary;
    console.info(`Pilote automatique : ${JSON.stringify(summary)}`);
    this.element.dataset.engineAutoplay = 'done';
    this.element.textContent =
      `Pilote automatique terminé\n${Math.round(summary.medianFps)} FPS médian · ${Math.round(summary.lowFps)} FPS au plus bas (5 %)\n` +
      `${summary.consoleErrors} erreur console · palier ${summary.tier}`;
  }

  /** @internal À chaque image affichée. */
  frame(nowMs: number): void {
    if (this.#lastMs !== null && this.#start && !this.#done) this.#durations.push(nowMs - this.#lastMs);
    this.#lastMs = nowMs;
  }
}
