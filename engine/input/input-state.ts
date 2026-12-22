export interface Axis2 {
  readonly x: number;
  readonly y: number;
}

export interface ActionBinding {
  /** Touches repérées par leur position (`KeyboardEvent.code`) : même emplacement en AZERTY et QWERTY. */
  readonly codes?: readonly string[];
  /** Touche repérée par la lettre imprimée, pour un raccourci mnémotechnique (« M » pour muet). */
  readonly letter?: string;
  /** Boutons de manette, numérotation « standard » : 0 = A / Croix, 1 = B / Rond, 2 = X / Carré… */
  readonly pad?: readonly number[];
  /** Libellé du bouton tactile. Sans libellé, l'action n'a pas de bouton à l'écran. */
  readonly touch?: string;
}

/** Position physique : ZQSD sur un clavier AZERTY, WASD sur un clavier QWERTY. */
const MOVE_KEYS: Readonly<Record<string, Axis2>> = {
  KeyW: { x: 0, y: 1 },
  KeyS: { x: 0, y: -1 },
  KeyA: { x: -1, y: 0 },
  KeyD: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: 1 },
  ArrowDown: { x: 0, y: -1 },
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
};
const PAD_MOVE: Readonly<Record<number, Axis2>> = {
  12: { x: 0, y: 1 },
  13: { x: 0, y: -1 },
  14: { x: -1, y: 0 },
  15: { x: 1, y: 0 },
};

const DEAD_ZONE = 0.18;
const STICK_LOOK_SPEED = 2.8; // rad/s

export const clampLength = ({ x, y }: Axis2, max = 1): Axis2 => {
  const length = Math.hypot(x, y);
  return length > max ? { x: (x / length) * max, y: (y / length) * max } : { x, y };
};

/** Zone morte radiale, puis remise à l'échelle : la sortie repart de 0 sans marche. */
export function deadZone(stick: Axis2): Axis2 {
  const length = Math.hypot(stick.x, stick.y);
  if (length <= DEAD_ZONE) return { x: 0, y: 0 };
  const scaled = Math.min(1, (length - DEAD_ZONE) / (1 - DEAD_ZONE));
  return { x: (stick.x / length) * scaled, y: (stick.y / length) * scaled };
}

export interface PadSnapshot {
  readonly axes: readonly number[];
  readonly buttons: readonly boolean[];
}

/** Commandes imposées pour un pas par le pilote automatique. */
export interface ScriptedFrame<Action extends string> {
  readonly move: Axis2;
  readonly look: Axis2;
  readonly hold: readonly Action[];
  readonly press: readonly Action[];
  /** Actions que le joueur garde malgré le pilote. */
  readonly passthrough: readonly Action[];
}

/**
 * État des commandes, sans aucune dépendance au navigateur.
 * Les événements arrivent n'importe quand ; `step` en donne une vue stable à chaque pas fixe.
 * Un appui bref survenu entre deux pas, ou pendant un hitstop, n'est jamais perdu.
 */
export class InputState<Action extends string> {
  readonly #bindings: ReadonlyMap<Action, ActionBinding>;
  /** Touches enfoncées, avec les actions retenues à l'appui : le relâchement reste cohérent. */
  readonly #keys = new Map<string, readonly Action[]>();
  readonly #touchButtons = new Set<Action>();
  #stick: Axis2 = { x: 0, y: 0 };
  #pad: PadSnapshot = { axes: [], buttons: [] };
  #lookDelta = { x: 0, y: 0 };
  readonly #latched = new Set<Action>();

  #script: (() => ScriptedFrame<Action> | null) | null = null;
  #scripted: ScriptedFrame<Action> | null = null;

  #pressed: ReadonlySet<Action> = new Set();
  #move: Axis2 = { x: 0, y: 0 };
  #look: Axis2 = { x: 0, y: 0 };

  constructor(actions: Readonly<Record<Action, ActionBinding>>) {
    this.#bindings = new Map(Object.entries(actions) as [Action, ActionBinding][]);
  }

  /** Déplacement voulu : x vers la droite, y vers l'avant, longueur de 0 à 1. */
  get move(): Axis2 {
    return this.#move;
  }

  /** Rotation de la vue demandée pendant ce pas, en radians : x vers la droite, y vers le haut. */
  get look(): Axis2 {
    return this.#look;
  }

  isDown(action: Action): boolean {
    if (this.#scripted && !this.#scripted.passthrough.includes(action)) return this.#scripted.hold.includes(action);
    if (this.#touchButtons.has(action)) return true;
    if (this.#bindings.get(action)?.pad?.some((index) => this.#pad.buttons[index])) return true;
    for (const actions of this.#keys.values()) if (actions.includes(action)) return true;
    return false;
  }

  /** `true` pendant un seul pas, juste après l'appui. */
  wasPressed(action: Action): boolean {
    return this.#pressed.has(action);
  }

  /** Déclenche une action sans appareil, par exemple depuis un bouton HTML. */
  press(action: Action): void {
    this.#latched.add(action);
  }

  /** @internal Retourne `true` si la touche sert au jeu. */
  keyDown(code: string, key: string): boolean {
    const isMove = code in MOVE_KEYS;
    if (this.#keys.has(code)) return isMove || this.#keys.get(code)!.length > 0;
    const actions: Action[] = [];
    for (const [action, binding] of this.#bindings) {
      if (binding.codes?.includes(code) || binding.letter?.toLowerCase() === key.toLowerCase()) actions.push(action);
    }
    if (!isMove && actions.length === 0) return false;
    this.#keys.set(code, actions);
    for (const action of actions) this.#latched.add(action);
    return true;
  }

  /** @internal */
  keyUp(code: string): void {
    this.#keys.delete(code);
  }

  /** @internal */
  touchButton(action: Action, down: boolean): void {
    if (!down) {
      this.#touchButtons.delete(action);
      return;
    }
    this.#touchButtons.add(action);
    this.#latched.add(action);
  }

  /** @internal */
  setStick(stick: Axis2): void {
    this.#stick = stick;
  }

  /** @internal */
  addLook(right: number, up: number): void {
    this.#lookDelta.x += right;
    this.#lookDelta.y += up;
  }

  /** @internal */
  setPad(pad: PadSnapshot): void {
    for (const [action, binding] of this.#bindings) {
      if (binding.pad?.some((index) => pad.buttons[index] && !this.#pad.buttons[index])) this.#latched.add(action);
    }
    this.#pad = pad;
  }

  /** @internal Relâche tout : la fenêtre a perdu le focus, les relâchements ne nous parviendront pas. */
  releaseAll(): void {
    this.#keys.clear();
    this.#touchButtons.clear();
    this.#stick = { x: 0, y: 0 };
    this.#pad = { axes: [], buttons: [] };
    this.#lookDelta = { x: 0, y: 0 };
  }

  /** @internal Le pilote fournit les commandes de chaque pas, jusqu'à ce qu'il retourne `null`. */
  follow(script: () => ScriptedFrame<Action> | null): void {
    this.#script = script;
  }

  /** @internal Fige la vue des commandes pour le pas qui commence. */
  step(dt: number): void {
    const pressed = [...this.#latched];
    this.#latched.clear();
    this.#scripted = this.#script?.() ?? null;
    if (this.#scripted) {
      const { move, look, press, passthrough } = this.#scripted;
      this.#pressed = new Set([...press, ...pressed.filter((action) => passthrough.includes(action))]);
      this.#move = clampLength(move);
      this.#look = look;
      this.#lookDelta = { x: 0, y: 0 };
      return;
    }
    this.#script = null;
    this.#pressed = new Set(pressed);

    const [lx = 0, ly = 0, rx = 0, ry = 0] = this.#pad.axes;
    const left = deadZone({ x: lx, y: -ly });
    const sources: Axis2[] = [this.#stick, left];
    // Deux touches pour la même direction (Z et flèche haut) ne s'additionnent pas.
    const keys = [...this.#keys.keys()].flatMap((code) => MOVE_KEYS[code] ?? []);
    const pad = this.#pad.buttons.flatMap((down, index) => (down && PAD_MOVE[index]) || []);
    const digital = [...keys, ...pad];
    const has = (axis: 'x' | 'y', sign: number) => Number(digital.some((key) => key[axis] === sign));
    sources.push({ x: has('x', 1) - has('x', -1), y: has('y', 1) - has('y', -1) });
    this.#move = clampLength({
      x: sources.reduce((sum, { x }) => sum + x, 0),
      y: sources.reduce((sum, { y }) => sum + y, 0),
    });

    const right = deadZone({ x: rx, y: -ry });
    this.#look = {
      x: this.#lookDelta.x + right.x * STICK_LOOK_SPEED * dt,
      y: this.#lookDelta.y + right.y * STICK_LOOK_SPEED * dt,
    };
    this.#lookDelta = { x: 0, y: 0 };
  }
}
