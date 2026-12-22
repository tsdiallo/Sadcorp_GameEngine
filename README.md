# Sadcorp GameEngine

Socle 3D pour mini-jeux navigateur, installables sur PC et mobile (PWA).
Three.js (WebGPU), Vite et TypeScript.

## Démarrer

Node 22.18 ou plus récent.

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
| `npm run check-asset -- <fichier.glb>` | Rapport JSON sur un asset |
| `npm run contact-sheet -- <fichier.glb>` | Planche-contact PNG, 6 angles |
| `npm run make-demo-asset` | Régénère la caisse de démonstration |
| `npm run verify` | Isolation, tests, build, puis contrôle headless avec captures dans `artifacts/verify/` |

Les commandes de jeu ciblent `sandbox-demo` par défaut. Pour un autre jeu : `GAME=mon-jeu npm run dev`
(PowerShell : `$env:GAME='mon-jeu'; npm run dev`).

## Organisation

```
engine/            moteur réutilisable, sans code propre à un jeu
  index.ts         API publique, seul module importable par un jeu
  assets/          chargement et normalisation des .glb
  core/            démarrage et boucle à pas fixe
  gpu/             détection WebGPU et paliers de qualité
  ui/              compteur FPS et écrans d'information
  pwa/             enregistrement du service worker
games/<jeu>/       une application autonome par jeu
studio/            Chambre Noire, outil de développement jamais livré aux joueurs
tools/             plugins Vite et inspection des assets
scripts/           contrôles en ligne de commande
tests/             tests unitaires
```

Un jeu n'importe que `@engine` et ses propres fichiers, la Chambre Noire aussi. `engine/` n'importe que Three.js et ses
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

## Assets `.glb`

```ts
const asset = await loadAsset('./assets/crate.glb', { height: 1.2 }); // options facultatives
scene.add(asset.object); // origine au centre de la base, posée en y = 0
asset.collider;          // { shape: 'box' | 'capsule', … } en mètres, séparé du visuel
```

Règles pour les outils et agents qui produisent des assets :

- **Unité** : le mètre. L'échelle du fichier est conservée, sauf si `height` impose une hauteur.
- **Orientation** : Y vers le haut, face avant vers +Z (réglages par défaut de l'export Blender,
  avec un modèle qui regarde vers −Y).
- **LOD** : nommer les objets `Nom_LOD0`, `Nom_LOD1`… du plus détaillé au plus simple.
- **Fichier autonome** : textures intégrées, sans compression Draco, Meshopt ni KTX2.
- **Collider** : capsule pour un objet élancé ou un personnage debout, boîte sinon. À forcer avec
  l'option `collider`. Aucune physique n'y est attachée.

### Contrôle automatique

```sh
npm run -s check-asset -- mon-asset.glb --max-triangles 20000 --max-mb 5 --out rapport.json
```

`-s` retire les lignes ajoutées par npm : la sortie est alors du JSON pur. Le champ `status` vaut `ok`,
`warning` (budget dépassé, unité douteuse, matériau non PBR) ou `error` (fichier refusé). Seul `error`
donne un code de sortie 1. Budgets par défaut : 50 000 triangles et 10 Mo.
Les dimensions sont mesurées par le code du moteur, donc identiques à celles en jeu.

### Chambre Noire

`npm run dev`, puis ouvrir `/studio.html` et déposer un `.glb`. Glisser pour tourner, molette pour
zoomer. `/studio.html?asset=assets/crate.glb` ouvre directement un asset du jeu.

`npm run contact-sheet -- mon-asset.glb --light golden` écrit une planche dans
`artifacts/contact-sheets/`. Éclairages : `neutral` (par défaut), `golden`, `noon`.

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
