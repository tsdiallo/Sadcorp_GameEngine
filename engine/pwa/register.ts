import { isDesktopApp } from '../platform.ts';

/**
 * Enregistre le `sw.js` généré au build. Sans effet en développement, où un cache
 * masquerait les modifications, ni dans l'application Windows, dont les fichiers sont déjà sur le disque. Un échec n'empêche pas le jeu de tourner.
 */
export function registerServiceWorker(url = './sw.js'): void {
  if (!import.meta.env.PROD || isDesktopApp() || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register(url).catch((error: unknown) => {
    console.warn('Service worker non enregistré :', error);
  });
}
