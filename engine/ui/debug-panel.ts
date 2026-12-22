import { applyStyles, FONT } from './styles.ts';

const REFRESH_MS = 250;
const format = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });

/** Compteurs de rendu, affichés avec `?debug` ou `?auto=1`. */
export class DebugPanel {
  readonly element = document.createElement('output');
  #shownAt = -Infinity;

  constructor() {
    this.element.dataset.engineDebug = '';
    this.element.setAttribute('aria-hidden', 'true');
    applyStyles(this.element, {
      position: 'absolute',
      top: 'calc(72px + env(safe-area-inset-top))',
      left: 'calc(8px + env(safe-area-inset-left))',
      padding: '2px 8px',
      borderRadius: '6px',
      background: 'rgb(10 14 22 / 72%)',
      color: '#dfe6f3',
      font: FONT,
      fontSize: '12px',
      fontVariantNumeric: 'tabular-nums',
      whiteSpace: 'nowrap',
      pointerEvents: 'none',
    });
  }

  frame(nowMs: number, { instances, drawCalls }: { instances: number; drawCalls: number }): void {
    if (nowMs - this.#shownAt < REFRESH_MS) return;
    this.#shownAt = nowMs;
    this.element.textContent = `${format.format(instances)} instances · ${format.format(drawCalls)} draw calls`;
  }
}
