import { Euler, Quaternion, Vector3, type Object3D } from 'three/webgpu';

const MAX_ANGLE = 0.06; // rad, à intensité 1
const MAX_OFFSET = 0.25; // m, à intensité 1
const MAX_FRAME_MS = 100;

/** Bruit lisse dans [-1, 1] : somme de sinus de fréquences sans rapport simple. */
const noise = (t: number, seed: number) =>
  (Math.sin(t * 61 + seed * 12.9) + Math.sin(t * 97.3 + seed * 78.2) + Math.sin(t * 37.7 + seed * 37.7)) / 3;

/**
 * Secousse visuelle, en temps réel : elle continue pendant un hitstop.
 * Le décalage n'existe que le temps du rendu, la caméra du jeu n'est jamais modifiée.
 */
export class ScreenShake {
  /** Multiplicateur global, par exemple pour un réglage d'accessibilité. */
  scale = 1;
  #shakes: { intensity: number; durationMs: number; elapsedMs: number }[] = [];
  #timeMs = 0;
  #lastMs: number | null = null;
  readonly #position = new Vector3();
  readonly #quaternion = new Quaternion();
  readonly #offset = new Vector3();
  readonly #euler = new Euler();
  readonly #twist = new Quaternion();

  trigger(intensity: number, durationMs: number): void {
    if (!(intensity >= 0) || !(durationMs >= 0) || !Number.isFinite(intensity + durationMs)) {
      throw new RangeError('screenShake : intensité (0 à 1) et durée en ms attendues');
    }
    if (intensity === 0 || durationMs === 0) return;
    this.#shakes.push({ intensity: Math.min(1, intensity), durationMs, elapsedMs: 0 });
  }

  /** Amplitude courante dans [0, 1] : la plus forte des secousses en cours. */
  get amplitude(): number {
    return this.#shakes.reduce(
      (max, { intensity, durationMs, elapsedMs }) =>
        Math.max(max, intensity * (1 - elapsedMs / durationMs) ** 2),
      0,
    );
  }

  /** Exécute `render` avec la caméra décalée, puis la remet exactement en place. */
  during(camera: Object3D, nowMs: number, render: () => void): void {
    const frameMs = Math.min(MAX_FRAME_MS, Math.max(0, nowMs - (this.#lastMs ?? nowMs)));
    this.#lastMs = nowMs;
    const amplitude = this.amplitude * this.scale;
    this.#timeMs += frameMs;
    for (const shake of this.#shakes) shake.elapsedMs += frameMs;
    this.#shakes = this.#shakes.filter(({ elapsedMs, durationMs }) => elapsedMs < durationMs);
    if (amplitude === 0) return render();

    this.#position.copy(camera.position);
    this.#quaternion.copy(camera.quaternion);
    const t = this.#timeMs / 1000;
    this.#offset.set(noise(t, 1), noise(t, 2), 0).multiplyScalar(MAX_OFFSET * amplitude);
    camera.position.add(this.#offset.applyQuaternion(camera.quaternion));
    this.#euler.set(noise(t, 3), noise(t, 4), noise(t, 5));
    this.#euler.x *= MAX_ANGLE * amplitude;
    this.#euler.y *= MAX_ANGLE * amplitude;
    this.#euler.z *= MAX_ANGLE * amplitude;
    camera.quaternion.multiply(this.#twist.setFromEuler(this.#euler));
    try {
      render();
    } finally {
      camera.position.copy(this.#position);
      camera.quaternion.copy(this.#quaternion);
    }
  }
}
