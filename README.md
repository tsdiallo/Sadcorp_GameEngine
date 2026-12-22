# Sadcorp GameEngine

Socle 3D pour mini-jeux navigateur, installables sur PC et mobile (PWA).
Three.js (WebGPU), Vite et TypeScript.

## Démarrer

Node 22.12 ou plus récent.

```sh
npm install
npx playwright install chromium   # une seule fois, pour npm run verify
npm run dev
```

| Commande | Rôle |
| --- | --- |
| `npm run dev` | Serveur de développement (sans service worker) |
| `npm run build` | Contrôle des types, puis build dans `dist/<jeu>/` |
| `npm run preview` | Sert le build, pour tester l'installation PWA |
| `npm test` | Tests unitaires |
| `npm run verify` | Isolation, tests, build, puis contrôle headless avec captures dans `artifacts/verify/` |

Toutes ciblent `sandbox-demo` par défaut. Pour un autre jeu : `GAME=mon-jeu npm run dev`
(PowerShell : `$env:GAME='mon-jeu'; npm run dev`).

## Organisation

```
engine/            moteur réutilisable, sans code propre à un jeu
  index.ts         API publique, seul module importable par un jeu
  core/            démarrage et boucle à pas fixe
  gpu/             détection WebGPU et paliers de qualité
  ui/              compteur FPS et écrans d'information
  pwa/             enregistrement du service worker
games/<jeu>/       une application autonome par jeu
tools/             génération du service worker au build
scripts/           contrôles en ligne de commande
tests/             tests unitaires
```

Un jeu n'importe que `@engine` et ses propres fichiers. `engine/` n'importe que Three.js et ses
propres fichiers. `npm run check:boundaries` le vérifie.

## Créer un jeu

Copier `games/sandbox-demo/`, puis adapter `index.html`, `public/manifest.webmanifest`, les icônes
et la scène :

```ts
import { startEngine, THREE } from '@engine';

void startEngine(document.querySelector<HTMLElement>('#app')!, ({ scene, camera, quality }) => {
  // Créer la scène ici.
  return {
    update(dt) {},    // simulation : toujours 1/60 s
    render(alpha) {}, // affichage : interpoler entre les deux derniers pas
  };
});
```

## Comportements à connaître

- **Pas fixe.** La simulation avance à 60 Hz quel que soit le framerate. Une image compte pour
  100 ms au plus : sous 10 FPS, le jeu ralentit au lieu de sauter.
- **Qualité.** Le palier est déduit de la famille de GPU. Pour le forcer : `?quality=low`, `medium`
  ou `high`. Plafonds de densité d'écran : 1, 1,5 et 2.
- **WebGPU obligatoire.** Sans WebGPU, ou si le GPU est perdu en cours de jeu, un message s'affiche.
  Il n'y a pas de repli sur WebGL2.
- **HTTPS.** WebGPU et l'installation exigent HTTPS ou `localhost`. Une adresse du type
  `http://192.168.x.x` ne fonctionne donc pas depuis un téléphone.
- **FPS dans `verify`.** Le GPU y est émulé par le processeur : ce chiffre ne reflète pas les
  performances réelles.
