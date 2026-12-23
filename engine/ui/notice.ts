import type { WebGpuFailure } from '../gpu/detect.ts';
import { isDesktopApp } from '../platform.ts';
import { applyStyles, FONT } from './styles.ts';

export interface Notice {
  readonly title: string;
  readonly message: string;
  readonly hints?: readonly string[];
  readonly detail?: string | undefined;
}

const UPDATE_HINT =
  'Utilise une version récente de Chrome ou Edge (PC, Android), ou Safari 26 et plus (Mac, iPhone, iPad).';
const ACCELERATION_HINT =
  "Vérifie que l'accélération matérielle est activée dans les réglages du navigateur.";
const WEBVIEW_HINT = 'Mets à jour Microsoft Edge WebView2 : il fournit WebGPU à cette application.';
const DRIVER_HINT = 'Mets à jour le système et les pilotes de la carte graphique.';

export function webGpuNotice(reason: WebGpuFailure, detail?: string): Notice {
  if (reason === 'insecure-context') {
    return {
      title: 'Connexion sécurisée requise',
      message: "Le navigateur n'autorise WebGPU que sur une adresse HTTPS ou sur localhost.",
      hints: ["Ouvre cette page avec une adresse qui commence par https://."],
    };
  }
  if (reason === 'no-api') {
    return {
      title: 'WebGPU indisponible',
      message: `${isDesktopApp() ? 'Cette version de WebView2' : 'Ce navigateur'} ne prend pas en charge WebGPU, la technologie d'affichage 3D de ce jeu.`,
      hints: isDesktopApp() ? [WEBVIEW_HINT, DRIVER_HINT] : [UPDATE_HINT],
    };
  }
  return {
    title: 'WebGPU indisponible',
    message: `${isDesktopApp() ? "L'application" : 'Le navigateur'} connaît WebGPU, mais n'a pas pu accéder à une carte graphique compatible.`,
    hints: isDesktopApp() ? [DRIVER_HINT, WEBVIEW_HINT] : [ACCELERATION_HINT, DRIVER_HINT, UPDATE_HINT],
    detail,
  };
}

/** Remplace le contenu du conteneur par un message plein écran lisible. */
export function showNotice(container: HTMLElement, notice: Notice): void {
  const screen = document.createElement('section');
  screen.setAttribute('role', 'alert');
  screen.dataset.engineNotice = '';
  applyStyles(screen, {
    position: 'absolute',
    inset: '0',
    display: 'grid',
    placeItems: 'center',
    padding: '24px',
    overflow: 'auto',
    background: '#12161f',
    color: '#e8ecf4',
    font: FONT,
    fontSize: '16px',
  });

  const card = document.createElement('div');
  applyStyles(card, { maxWidth: '34rem' });

  const title = document.createElement('h1');
  title.textContent = notice.title;
  applyStyles(title, { margin: '0 0 12px', fontSize: '24px', lineHeight: '1.25' });

  const message = document.createElement('p');
  message.textContent = notice.message;
  applyStyles(message, { margin: '0 0 16px' });
  card.append(title, message);

  if (notice.hints?.length) {
    const list = document.createElement('ul');
    applyStyles(list, { margin: '0 0 20px', paddingLeft: '20px' });
    for (const hint of notice.hints) {
      const item = document.createElement('li');
      item.textContent = hint;
      applyStyles(item, { marginBottom: '6px' });
      list.append(item);
    }
    card.append(list);
  }

  if (notice.detail) {
    const detail = document.createElement('p');
    detail.textContent = `Détail technique : ${notice.detail}`;
    applyStyles(detail, {
      margin: '0 0 20px',
      color: '#a3adc2',
      fontSize: '13px',
      overflowWrap: 'anywhere',
    });
    card.append(detail);
  }

  const retry = document.createElement('button');
  retry.type = 'button';
  retry.textContent = 'Réessayer';
  retry.addEventListener('click', () => location.reload());
  applyStyles(retry, {
    padding: '10px 18px',
    border: '0',
    borderRadius: '8px',
    background: '#ffb454',
    color: '#12161f',
    font: 'inherit',
    fontWeight: '600',
    cursor: 'pointer',
  });
  card.append(retry);

  screen.append(card);
  container.replaceChildren(screen);
}
