const STEPS = [1, 0.85, 0.72, 0.6] as const;
const WINDOW_MS = 1000; // durée d'une mesure
const SLOW_MS = 20; // 50 FPS
const FAST_MS = 17.6; // 57 FPS : un écran à 60 Hz ne descend pas sous 16,7
const GLITCH_MS = 250; // onglet masqué, chargement : ne dit rien du GPU
const MIN_GAIN = 0.95;
const FIRST_WAIT_MS = 10_000;
const LONGEST_WAIT_MS = 160_000;

/**
 * Baisse la résolution de rendu quand l'image passe sous 50 FPS pendant une seconde, et la remonte
 * prudemment ensuite. Changer de résolution coûte une image : chaque échec double le délai avant le prochain essai.
 * Si réduire l'image n'accélère rien, le processeur est en cause : la résolution est rendue.
 */
export class AdaptiveResolution {
  #step = 0;
  #lastMs: number | null = null;
  #elapsed = 0;
  #frames = 0;
  #stableMs = 0;
  #waitMs = FIRST_WAIT_MS;
  /** Durée d'image avant la dernière baisse, tant que son effet n'est pas mesuré. */
  #before: number | null = null;
  #pausedMs = 0;

  /** Part de la résolution maximale, de 0,6 à 1. */
  get scale(): number {
    return STEPS[this.#step]!;
  }

  /** À appeler à chaque image. Retourne `true` si `scale` vient de changer. */
  frame(nowMs: number): boolean {
    const frameMs = this.#lastMs === null ? 0 : nowMs - this.#lastMs;
    this.#lastMs = nowMs;
    if (frameMs <= 0 || frameMs > GLITCH_MS) return this.#restart();
    this.#elapsed += frameMs;
    this.#frames += 1;
    if (this.#elapsed < WINDOW_MS) return false;
    const [average, elapsed] = [this.#elapsed / this.#frames, this.#elapsed];
    this.#restart();
    return this.#judge(average, elapsed);
  }

  /** Oublie la mesure en cours, par exemple pendant qu'un clip s'enregistre. */
  hold(): void {
    this.#lastMs = null;
    this.#restart();
  }

  #restart(): false {
    this.#elapsed = 0;
    this.#frames = 0;
    return false;
  }

  #judge(average: number, elapsed: number): boolean {
    const before = this.#before;
    this.#before = null;
    if (before !== null && average > SLOW_MS && average > before * MIN_GAIN) {
      this.#step -= 1;
      this.#pausedMs = this.#backOff();
      return true;
    }
    if (this.#pausedMs > 0) {
      this.#pausedMs -= elapsed;
      return false;
    }
    if (average > SLOW_MS) {
      if (this.#stableMs > 0 && this.#stableMs < this.#waitMs) this.#backOff();
      this.#stableMs = 0;
      if (this.#step === STEPS.length - 1) return false;
      this.#before = average;
      this.#step += 1;
      return true;
    }
    this.#stableMs = average < FAST_MS ? this.#stableMs + elapsed : 0;
    if (this.#step === 0 || this.#stableMs < this.#waitMs) return false;
    this.#stableMs = 0;
    this.#step -= 1;
    return true;
  }

  #backOff(): number {
    this.#waitMs = Math.min(LONGEST_WAIT_MS, this.#waitMs * 2);
    return this.#waitMs;
  }
}
