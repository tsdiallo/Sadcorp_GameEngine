import type { AudioManager } from './audio.ts';

/** Effets de ressenti, fournis à chaque jeu par le contexte du moteur. */
export interface Feel {
  /** Gèle toute la simulation, sans rattrapage ensuite. Valeurs usuelles : 30 à 60 ms. */
  hitstop(ms: number): void;
  /** Secoue l'image. `intensity` de 0 à 1, `duration` en ms. Continue pendant un hitstop. */
  screenShake(intensity: number, duration: number): void;
  readonly audio: AudioManager;
}
