/** Courbes d'animation : `t` va de 0 à 1, le résultat part de 0 et finit à 1. */
export type EasingFunction = (t: number) => number;

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));

export const ease = {
  linear: (t) => clamp01(t),
  inQuad: (t) => clamp01(t) ** 2,
  outQuad: (t) => 1 - (1 - clamp01(t)) ** 2,
  inOutCubic: (t) => {
    const x = clamp01(t);
    return x < 0.5 ? 4 * x ** 3 : 1 - (2 - 2 * x) ** 3 / 2;
  },
  outExpo: (t) => (t >= 1 ? 1 : 1 - 2 ** (-10 * clamp01(t))),
  /** Dépasse légèrement la cible puis revient. */
  outBack: (t) => {
    const x = clamp01(t) - 1;
    return 1 + 2.70158 * x ** 3 + 1.70158 * x ** 2;
  },
  /** Oscille autour de la cible avant de se poser. */
  outElastic: (t) => {
    const x = clamp01(t);
    if (x === 0 || x === 1) return x;
    return 2 ** (-10 * x) * Math.sin(((x * 10 - 0.75) * 2 * Math.PI) / 3) + 1;
  },
} as const satisfies Record<string, EasingFunction>;
