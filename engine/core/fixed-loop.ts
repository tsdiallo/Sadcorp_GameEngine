export interface FixedLoopOptions {
  /** Fréquence de simulation, en Hz. */
  readonly hz?: number;
  /** Durée maximale prise en compte pour une image, en ms. Le surplus est abandonné. */
  readonly maxFrameMs?: number;
}

export const SIMULATION_HZ = 60;

/**
 * Convertit des images de durée variable en pas de simulation de durée fixe.
 *
 * Classe pure : elle ne lit aucune horloge et ne dépend ni du DOM ni du rendu.
 * À séquence de timestamps identique, la séquence de pas est identique.
 */
export class FixedLoop {
  readonly stepMs: number;
  readonly stepSeconds: number;
  readonly maxFrameMs: number;

  #lastMs: number | null = null;
  #accumulatorMs = 0;
  #steps = 0;
  #droppedMs = 0;
  readonly #update: (dtSeconds: number) => void;

  constructor(update: (dtSeconds: number) => void, options: FixedLoopOptions = {}) {
    const { hz = SIMULATION_HZ, maxFrameMs = 100 } = options;
    this.stepMs = 1000 / hz;
    this.stepSeconds = 1 / hz;
    if (!(hz > 0) || !(maxFrameMs >= this.stepMs)) {
      throw new RangeError('FixedLoop : hz doit être > 0 et maxFrameMs >= un pas');
    }
    this.maxFrameMs = maxFrameMs;
    this.#update = update;
  }

  /** Nombre total de pas exécutés. */
  get steps(): number {
    return this.#steps;
  }

  /** Temps réel abandonné par le clamp (gros à-coup, onglet en arrière-plan). */
  get droppedMs(): number {
    return this.#droppedMs;
  }

  /**
   * Avance jusqu'à `nowMs` en exécutant 0 à N pas.
   * Retourne alpha dans [0, 1[ : la position du rendu entre les deux derniers états simulés.
   */
  advance(nowMs: number): number {
    const elapsed = this.#lastMs === null ? 0 : Math.max(0, nowMs - this.#lastMs);
    this.#lastMs = nowMs;

    const frame = Math.min(elapsed, this.maxFrameMs);
    this.#droppedMs += elapsed - frame;
    this.#accumulatorMs += frame;

    while (this.#accumulatorMs >= this.stepMs) {
      this.#accumulatorMs -= this.stepMs;
      this.#steps += 1;
      this.#update(this.stepSeconds);
    }
    return this.#accumulatorMs / this.stepMs;
  }
}
