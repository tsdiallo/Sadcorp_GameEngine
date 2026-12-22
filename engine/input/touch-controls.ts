import { applyStyles, FONT } from '../ui/styles.ts';
import { clampLength, type ActionBinding, type InputState } from './input-state.ts';

const STICK_SIZE = 120;
const KNOB_SIZE = 52;
const REACH = (STICK_SIZE - KNOB_SIZE) / 2;
const BUTTON_SIZE = 76;
const EDGE = 24;

const RING = {
  position: 'absolute',
  borderRadius: '50%',
  border: '2px solid rgb(255 255 255 / 45%)',
  background: 'rgb(16 22 34 / 40%)',
  boxSizing: 'border-box',
} as const;

/** Joystick flottant à gauche, boutons d'action à droite, hors des zones réservées du téléphone. */
export class TouchControls<Action extends string> {
  readonly element = document.createElement('div');
  readonly #stick = document.createElement('div');
  readonly #knob = document.createElement('div');
  readonly #state: InputState<Action>;
  #pointer: { id: number; x: number; y: number } | null = null;

  constructor(
    actions: Readonly<Record<Action, ActionBinding>>,
    state: InputState<Action>,
    signal: AbortSignal,
  ) {
    this.#state = state;
    this.element.dataset.engineTouch = '';
    this.element.setAttribute('aria-hidden', 'true');
    applyStyles(this.element, { position: 'absolute', inset: '0', pointerEvents: 'none', display: 'none' });

    applyStyles(this.#stick, { ...RING, width: `${STICK_SIZE}px`, height: `${STICK_SIZE}px` });
    this.#stick.dataset.engineStick = '';
    applyStyles(this.#knob, {
      ...RING,
      width: `${KNOB_SIZE}px`,
      height: `${KNOB_SIZE}px`,
      left: `${REACH - 2}px`,
      top: `${REACH - 2}px`,
      background: 'rgb(255 255 255 / 55%)',
    });
    this.#stick.append(this.#knob);
    this.element.append(this.#stick);
    this.#rest();

    const buttons = document.createElement('div');
    applyStyles(buttons, {
      position: 'absolute',
      right: `calc(${EDGE}px + env(safe-area-inset-right))`,
      bottom: `calc(${EDGE}px + env(safe-area-inset-bottom))`,
      display: 'flex',
      flexDirection: 'column-reverse',
      gap: '16px',
    });
    for (const [action, { touch }] of Object.entries(actions) as [Action, ActionBinding][]) {
      if (touch) buttons.append(this.#button(action, touch, signal));
    }
    this.element.append(buttons);
  }

  show(): void {
    this.element.style.display = 'block';
  }

  /** Le joystick apparaît sous le doigt : inutile de viser. */
  begin(id: number, x: number, y: number): boolean {
    if (this.#pointer) return false;
    this.#pointer = { id, x, y };
    applyStyles(this.#stick, { left: `${x - STICK_SIZE / 2}px`, top: `${y - STICK_SIZE / 2}px`, bottom: 'auto', opacity: '1' });
    return true;
  }

  move(id: number, x: number, y: number): boolean {
    if (this.#pointer?.id !== id) return false;
    const offset = clampLength({ x: x - this.#pointer.x, y: y - this.#pointer.y }, REACH);
    this.#knob.style.transform = `translate(${offset.x}px, ${offset.y}px)`;
    this.#state.setStick({ x: offset.x / REACH, y: -offset.y / REACH });
    return true;
  }

  end(id: number): boolean {
    if (this.#pointer?.id !== id) return false;
    this.release();
    return true;
  }

  release(): void {
    this.#pointer = null;
    this.#state.setStick({ x: 0, y: 0 });
    this.#rest();
  }

  #rest(): void {
    this.#knob.style.transform = '';
    applyStyles(this.#stick, {
      left: `calc(${EDGE}px + env(safe-area-inset-left))`,
      top: 'auto',
      bottom: `calc(${EDGE}px + env(safe-area-inset-bottom))`,
      opacity: '0.6',
    });
  }

  #button(action: Action, label: string, signal: AbortSignal): HTMLElement {
    const button = document.createElement('div');
    button.textContent = label;
    button.dataset.engineAction = action;
    applyStyles(button, {
      ...RING,
      position: 'static',
      display: 'grid',
      placeItems: 'center',
      width: `${BUTTON_SIZE}px`,
      height: `${BUTTON_SIZE}px`,
      color: '#fff',
      font: FONT,
      fontSize: '15px',
      fontWeight: '600',
      pointerEvents: 'auto',
      touchAction: 'none',
    });
    const set = (down: boolean) => {
      button.style.background = down ? 'rgb(255 159 67 / 75%)' : RING.background;
      this.#state.touchButton(action, down);
    };
    button.addEventListener('pointerdown', (event) => {
      event.stopPropagation();
      button.setPointerCapture(event.pointerId);
      set(true);
    }, { signal });
    for (const type of ['pointerup', 'pointercancel'] as const) {
      button.addEventListener(type, () => set(false), { signal });
    }
    return button;
  }
}
