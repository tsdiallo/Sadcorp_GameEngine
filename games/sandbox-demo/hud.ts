import type { CameraMode, Input } from '@engine';

export type SandboxAction = 'jump' | 'shock' | 'tps' | 'topdown' | 'chase' | 'mute' | 'reset';

const BUTTONS: readonly { action: SandboxAction; text: string; title: string }[] = [
  { action: 'tps', text: '1', title: 'Caméra troisième personne' },
  { action: 'topdown', text: '2', title: 'Caméra de dessus' },
  { action: 'chase', text: '3', title: 'Caméra de poursuite' },
  { action: 'mute', text: 'Son', title: 'Couper ou remettre le son' },
];

const STYLE = `
  .hud { position: absolute; top: calc(8px + env(safe-area-inset-top)); right: calc(8px + env(safe-area-inset-right)); display: flex; gap: 6px; }
  .hud button { min-width: 44px; height: 44px; padding: 0 10px; border: 1px solid rgb(255 255 255 / 35%); border-radius: 8px;
    background: #182130; color: #e8ecf4; font: 600 15px system-ui, sans-serif; pointer-events: auto; cursor: pointer; }
  .hud button[aria-pressed='true'] { background: #ff9f43; color: #1a1206; }
  .hud button:focus-visible { outline: 3px solid #fff; outline-offset: 2px; }
  .help { position: absolute; left: 50%; bottom: 12px; translate: -50%; margin: 0; padding: 4px 12px; border-radius: 6px;
    background: rgb(10 14 22 / 70%); color: #dfe6f3; font: 13px/1.5 system-ui, sans-serif; white-space: nowrap; }
  @media (hover: none), (max-width: 760px) { .help { display: none; } }
`;

/** Barre d'essai : les mêmes actions que le clavier, accessibles à la souris et au doigt. */
export function createHud(overlay: HTMLElement, input: Input<SandboxAction>) {
  const style = document.createElement('style');
  style.textContent = STYLE;

  const bar = document.createElement('div');
  bar.className = 'hud';
  const buttons = new Map(
    BUTTONS.map(({ action, text, title }) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = text;
      button.title = title;
      button.setAttribute('aria-label', title);
      button.addEventListener('click', () => input.press(action));
      bar.append(button);
      return [action, button] as const;
    }),
  );

  const help = document.createElement('p');
  help.className = 'help';
  help.textContent =
    'ZQSD, WASD ou flèches : bouger · Espace : sauter · F : choc · 1 2 3 : caméra · M : son · R : replacer · glisser : regarder';
  overlay.append(style, bar, help);

  return {
    show(mode: CameraMode, muted: boolean) {
      for (const [action, button] of buttons) {
        button.setAttribute('aria-pressed', String(action === 'mute' ? !muted : action === mode));
      }
    },
  };
}
