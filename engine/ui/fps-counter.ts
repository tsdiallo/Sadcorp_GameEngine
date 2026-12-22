import { applyStyles, FONT } from './styles.ts';

const REFRESH_MS = 500;

/** Compteur d'images réellement rendues, rafraîchi deux fois par seconde. */
export class FpsCounter {
  readonly element = document.createElement('output');
  #fps = 0;
  #frames = 0;
  #windowStartMs: number | null = null;
  readonly #label: string;

  constructor(label: string) {
    this.#label = label;
    this.element.setAttribute('aria-hidden', 'true');
    applyStyles(this.element, {
      position: 'absolute',
      top: 'max(8px, env(safe-area-inset-top))',
      left: 'max(8px, env(safe-area-inset-left))',
      padding: '2px 8px',
      borderRadius: '6px',
      background: 'rgb(10 14 22 / 55%)',
      color: '#dfe6f3',
      font: FONT,
      fontSize: '12px',
      fontVariantNumeric: 'tabular-nums',
      pointerEvents: 'none',
    });
    this.element.textContent = `-- FPS · ${label}`;
  }

  get fps(): number {
    return this.#fps;
  }

  frame(nowMs: number): void {
    if (this.#windowStartMs === null) {
      this.#windowStartMs = nowMs;
      return;
    }
    this.#frames += 1;
    const elapsed = nowMs - this.#windowStartMs;
    if (elapsed < REFRESH_MS) return;
    this.#fps = (this.#frames * 1000) / elapsed;
    this.#frames = 0;
    this.#windowStartMs = nowMs;
    this.element.textContent = `${Math.round(this.#fps)} FPS · ${this.#label}`;
  }
}
