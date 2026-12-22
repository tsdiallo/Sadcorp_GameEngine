import { InputState, type ActionBinding } from './input-state.ts';
import { TouchControls } from './touch-controls.ts';
import { lockViewport } from './viewport.ts';

export interface InputOptions<Action extends string> {
  /** Actions du jeu et leurs commandes. Le déplacement et la vue sont toujours fournis. */
  readonly actions: Readonly<Record<Action, ActionBinding>>;
}

/** Commandes vues par le jeu. À lire dans `update` : elles sont figées pour chaque pas. */
export type Input<Action extends string = string> = Pick<
  InputState<Action>,
  'move' | 'look' | 'isDown' | 'wasPressed' | 'press'
>;

const DRAG_LOOK_SPEED = 0.005; // rad par pixel

/** Un champ de saisie garde toutes ses touches ; un bouton garde celles qui l'activent. */
function belongsToPage(event: KeyboardEvent): boolean {
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest('input, select, textarea, [contenteditable]')) return true;
  return (event.code === 'Space' || event.code === 'Enter') && !!target?.closest('button, a');
}

/** Relie les événements du navigateur (clavier, souris, tactile, manette) à un `InputState`. */
export class InputDevices<Action extends string> {
  readonly state: InputState<Action>;
  readonly #touch: TouchControls<Action>;

  constructor(container: HTMLElement, overlay: HTMLElement, { actions }: InputOptions<Action>, signal: AbortSignal) {
    this.state = new InputState(actions);
    this.#touch = new TouchControls(actions, this.state, signal);
    overlay.prepend(this.#touch.element);
    lockViewport(container, signal);
    if (matchMedia('(hover: none) and (pointer: coarse)').matches) this.#touch.show();

    this.#listenKeyboard(signal);
    this.#listenPointers(container, signal);
    const release = () => {
      this.state.releaseAll();
      this.#touch.release();
    };
    window.addEventListener('blur', release, { signal });
    document.addEventListener('visibilitychange', () => document.hidden && release(), { signal });
  }

  /** Lit la manette, qui n'émet pas d'événements. À appeler à chaque image. */
  poll(): void {
    const pads = navigator.getGamepads?.() ?? [];
    const pad = pads.find((candidate) => candidate?.connected && candidate.mapping === 'standard');
    this.state.setPad(
      pad ? { axes: pad.axes, buttons: pad.buttons.map(({ pressed }) => pressed) } : { axes: [], buttons: [] },
    );
  }

  #listenKeyboard(signal: AbortSignal): void {
    window.addEventListener(
      'keydown',
      (event) => {
        // Les raccourcis du navigateur (Ctrl+S, Cmd+R…) restent au navigateur.
        if (event.ctrlKey || event.metaKey || event.altKey || belongsToPage(event)) return;
        if (this.state.keyDown(event.code, event.key)) event.preventDefault();
      },
      { signal },
    );
    window.addEventListener('keyup', (event) => this.state.keyUp(event.code), { signal });
  }

  #listenPointers(container: HTMLElement, signal: AbortSignal): void {
    const drags = new Map<number, { x: number; y: number }>();
    container.addEventListener(
      'pointerdown',
      (event) => {
        if (event.target instanceof Element && event.target.closest('button, a, input, select, textarea')) return;
        const { left, top, width } = container.getBoundingClientRect();
        const [x, y] = [event.clientX - left, event.clientY - top];
        if (event.pointerType === 'touch') {
          this.#touch.show();
          if (x < width / 2 && this.#touch.begin(event.pointerId, x, y)) return;
        }
        drags.set(event.pointerId, { x, y });
      },
      { signal },
    );
    // Sur `window` : un doigt ou une souris qui sort du cadre reste suivi.
    window.addEventListener(
      'pointermove',
      (event) => {
        const { left, top } = container.getBoundingClientRect();
        const [x, y] = [event.clientX - left, event.clientY - top];
        if (this.#touch.move(event.pointerId, x, y)) return;
        const last = drags.get(event.pointerId);
        if (!last) return;
        this.state.addLook((x - last.x) * DRAG_LOOK_SPEED, (last.y - y) * DRAG_LOOK_SPEED);
        drags.set(event.pointerId, { x, y });
      },
      { signal },
    );
    for (const type of ['pointerup', 'pointercancel'] as const) {
      window.addEventListener(
        type,
        (event) => {
          this.#touch.end(event.pointerId);
          drags.delete(event.pointerId);
        },
        { signal },
      );
    }
  }
}
