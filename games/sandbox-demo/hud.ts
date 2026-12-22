import type { CameraMode, Input } from '@engine';

export type DemoAction =
  | 'handbrake' | 'gas' | 'brake' | 'tps' | 'topdown' | 'chase' | 'mute' | 'reset' | 'clip';

const CAMERAS: Readonly<Record<CameraMode, string>> = { tps: 'libre', topdown: 'de dessus', chase: 'poursuite' };

const BUTTONS: readonly { action: DemoAction; text: string; title: string }[] = [
  { action: 'tps', text: '1', title: 'Caméra libre' },
  { action: 'topdown', text: '2', title: 'Caméra de dessus' },
  { action: 'chase', text: '3', title: 'Caméra de poursuite' },
  { action: 'mute', text: 'Son', title: 'Couper ou remettre le son' },
];

const STYLE = `
  .hud { position: absolute; top: calc(8px + env(safe-area-inset-top)); right: calc(8px + env(safe-area-inset-right));
    display: grid; grid-auto-flow: column; justify-items: end; gap: 6px; }
  .hud button { grid-row: 1; min-width: 44px; height: 44px; padding: 0 10px; border: 1px solid rgb(255 255 255 / 25%); border-radius: 8px;
    background: rgb(10 14 22 / 72%); color: #f3efe8; font: 600 15px system-ui, sans-serif; pointer-events: auto; cursor: pointer; }
  .hud button[aria-pressed='true'] { background: #ff9f43; color: #1a1206; }
  .hud button:focus-visible { outline: 3px solid #fff; outline-offset: 2px; }
  .hud .clip::before { content: ''; display: block; width: 14px; height: 14px; margin: auto; border-radius: 50%; background: #ff5a4d; }
  .hud .clip[aria-pressed='true'] { background: #ff5a4d; }
  .hud .clip[aria-pressed='true']::before { border-radius: 2px; background: #fff; }
  .status, .help { position: absolute; margin: 0; border-radius: 6px; background: rgb(10 14 22 / 72%); color: #f3efe8;
    font: 13px/1.5 system-ui, sans-serif; }
  .status { left: calc(8px + env(safe-area-inset-left)); top: calc(42px + env(safe-area-inset-top)); padding: 2px 8px;
    font-variant-numeric: tabular-nums; }
  .help { left: 50%; bottom: 12px; translate: -50%; padding: 4px 12px; white-space: nowrap; }
  .help-touch { display: none; }
  @media (max-width: 900px) { .help { width: min(340px, 100vw - 48px); box-sizing: border-box; white-space: normal; text-align: center; } }
  @media (max-width: 560px) {
    .hud .clip { grid-row: 2; grid-column: 4; }
    /* Entre les boutons et les compteurs de débogage : avec le chrono, la ligne est plus large que la place à gauche des boutons. */
    .status { top: calc(53px + env(safe-area-inset-top)); padding: 1px 8px; font-size: 12px; line-height: 1.3;
      box-sizing: border-box; max-width: calc(100vw - 72px); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  }
  @media (hover: none) and (pointer: coarse) {
    .help { bottom: calc(160px + env(safe-area-inset-bottom)); width: auto; white-space: nowrap; animation: fade 1s 10s forwards; }
    .help-keys { display: none; }
    .help-touch { display: inline; }
  }
  @keyframes fade { to { opacity: 0; } }
`;

/** HUD minimal : caméra active, vitesse, aide, et les mêmes actions que le clavier. */
export function createHud(overlay: HTMLElement, input: Input<DemoAction>) {
  const style = document.createElement('style');
  style.textContent = STYLE;

  const bar = document.createElement('div');
  bar.className = 'hud';
  const addButton = (action: DemoAction, text: string, title: string) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.title = title;
    button.setAttribute('aria-label', title);
    button.addEventListener('click', () => input.press(action));
    bar.append(button);
    return button;
  };
  const buttons = BUTTONS.map(({ action, text, title }) => [action, addButton(action, text, title)] as const);
  const clip = addButton('clip', '', 'Enregistrer un clip de 10 secondes');
  clip.classList.add('clip');

  const status = document.createElement('p');
  status.className = 'status';
  const help = document.createElement('p');
  help.className = 'help';
  help.innerHTML = `
    <span class="help-keys">ZQSD, WASD ou flèches : conduire · Espace : frein à main · 1 2 3 : caméra · C : clip · M : son · R : départ</span>
    <span class="help-touch">Joystick : conduire · Frein : déraper</span>`;
  overlay.append(style, bar, status, help);

  return {
    show(state: { mode: CameraMode; muted: boolean; recording: boolean; speed: number; lap: number | null }) {
      for (const [action, button] of buttons) {
        button.setAttribute('aria-pressed', String(action === 'mute' ? !state.muted : action === state.mode));
      }
      clip.setAttribute('aria-pressed', String(state.recording));
      const lap = state.lap === null ? '' : ` · tour ${state.lap.toFixed(1).replace('.', ',')} s`;
      const text = `${Math.round(Math.abs(state.speed) * 3.6)} km/h · vue ${CAMERAS[state.mode]}${lap}`;
      if (status.textContent !== text) status.textContent = text;
    },
  };
}
