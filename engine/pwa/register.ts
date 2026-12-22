/**
 * Enregistre le `sw.js` généré au build. Sans effet en développement, où un cache
 * masquerait les modifications. Un échec n'empêche pas le jeu de tourner.
 */
export function registerServiceWorker(url = './sw.js'): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register(url).catch((error: unknown) => {
    console.warn('Service worker non enregistré :', error);
  });
}
