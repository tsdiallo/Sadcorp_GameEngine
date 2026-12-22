import { applyStyles } from '../ui/styles.ts';

/**
 * Plein écran sans geste parasite : ni défilement, ni zoom, ni rebond, ni menu d'appui long.
 * `100dvh` suit la hauteur réellement visible quand les barres du navigateur mobile bougent.
 */
export function lockViewport(container: HTMLElement, signal: AbortSignal): void {
  for (const element of [document.documentElement, document.body]) {
    applyStyles(element, { margin: '0', height: '100%', overflow: 'hidden', overscrollBehavior: 'none' });
  }
  applyStyles(container, {
    position: 'fixed',
    inset: '0 0 auto',
    width: '100%',
    height: '100dvh',
    overflow: 'hidden',
    touchAction: 'none',
    userSelect: 'none',
  });
  container.style.setProperty('-webkit-user-select', 'none');
  container.style.setProperty('-webkit-touch-callout', 'none');
  container.style.setProperty('-webkit-tap-highlight-color', 'transparent');

  const block = (event: Event) => event.preventDefault();
  container.addEventListener('contextmenu', block, { signal });
  // Safari : pincement, et double appui que `touch-action` ne couvre pas sur toutes les versions.
  document.addEventListener('gesturestart', block, { signal, passive: false });
  container.addEventListener('dblclick', block, { signal, passive: false });
}
