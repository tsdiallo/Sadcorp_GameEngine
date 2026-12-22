import { SIMULATION_HZ } from '../core/fixed-loop.ts';

const STEP_MS = 1000 / SIMULATION_HZ;

/**
 * Gel bref de la simulation, compté en pas fixes : identique à tous les framerates,
 * et jamais rattrapé ensuite.
 */
export class Hitstop {
  #remaining = 0;
  #held = false;

  /** Arrondi au pas de simulation. Deux gels simultanés ne s'additionnent pas : le plus long gagne. */
  trigger(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) throw new RangeError('hitstop : durée en ms attendue');
    this.#remaining = Math.max(this.#remaining, Math.round(ms / STEP_MS));
  }

  /** À appeler une fois par pas. Retourne `true` si ce pas est gelé. */
  step(): boolean {
    this.#held = this.#remaining > 0;
    if (this.#held) this.#remaining -= 1;
    return this.#held;
  }

  /**
   * Pendant le gel, l'image reste sur le dernier état simulé. Sans cela l'interpolation
   * rejouerait en boucle le trajet entre les deux derniers pas.
   */
  alpha(alpha: number): number {
    return this.#held || this.#remaining > 0 ? 1 : alpha;
  }
}
