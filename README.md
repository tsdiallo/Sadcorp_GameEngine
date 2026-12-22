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
| `/editor.html` pendant `npm run dev` | Éditeur de niveaux |
| `/studio.html` pendant `npm run dev` | Chambre Noire, pour inspecter un `.glb` |
| `npm run build` | Contrôle des types, puis build dans `dist/<jeu>/` |
| `npm run preview` | Sert le build, pour tester l'installation PWA |
| `npm test` | Tests unitaires |
| `npm run check-asset -- <fichier.glb>` | Rapport JSON sur un asset |
| `npm run contact-sheet -- <fichier.glb>` | Planche-contact PNG, 6 angles |
| `npm run make-demo-asset` | Régénère la caisse et la voiture de démonstration |
| `npm run autoplay` | Joue `/?auto=1`, captures PC et mobile et métriques dans `artifacts/autoplay/` |
| `npm run verify` | Isolation, tests, build, puis contrôle headless avec captures dans `artifacts/verify/` (environ 5 min sans GPU) |

Les commandes de jeu ciblent `sandbox-demo` par défaut. Pour un autre jeu : `GAME=mon-jeu npm run dev`
(PowerShell : `$env:GAME='mon-jeu'; npm run dev`).

## Organisation

```
engine/            moteur réutilisable, sans code propre à un jeu
  index.ts         API publique, seul module importable par un jeu
  assets/          chargement et normalisation des .glb
  capture/         enregistrement de clips vidéo
  config/          réglages config.json, validés et rechargés à chaud
  core/            démarrage, boucle à pas fixe, pilote automatique
  feel/            hitstop, secousse, easing, ressorts, audio, caméras
  gpu/             détection WebGPU, paliers de qualité et résolution adaptative
  input/           clavier, manette, tactile et viewport mobile
  level/           niveaux level.json : schéma, validation, chargement, zones de déclenchement
  physics/         Rapier (WASM), avancé par la boucle fixe, véhicules
  render/          ciel HDRI, soleil, reflets, brume, matières, post-traitement, poussière
  ui/              compteur FPS, compteurs de rendu et écrans d'information
  world/           terrain généré par une graine et végétation instanciée
  pwa/             enregistrement du service worker
games/<jeu>/       une application autonome par jeu
editor/            éditeur de niveaux, outil de développement jamais livré aux joueurs
studio/            Chambre Noire, outil de développement jamais livré aux joueurs
tools/             plugins Vite et inspection des assets
scripts/           contrôles en ligne de commande
tests/             tests unitaires
```

Un jeu n'importe que `@engine` et ses propres fichiers ; l'éditeur et la Chambre Noire aussi. `engine/` n'importe que Three.js, Rapier
et ses propres fichiers. `npm run check:boundaries` le vérifie.

## Scène vitrine

`games/sandbox-demo/` : une voiture de rallye sur une piste de steppe, au soleil rasant.

| Commande | Clavier | Manette | Tactile |
| --- | --- | --- | --- |
| Conduire | ZQSD, WASD ou flèches | Stick gauche, gâchettes | Joystick |
| Frein à main | Espace | A / Croix | « Frein » |
| Caméra libre, de dessus, de poursuite | 1, 2, 3 | | Boutons |
| Clip vidéo | C | | Bouton rouge |
| Son, retour au départ | M, R | Start (départ) | Bouton « Son » |

Pour utiliser une autre voiture, remplacer `public/assets/rally-car.glb`. Ses roues doivent être des objets
nommés `Roue_AVG`, `Roue_AVD`, `Roue_ARG` et `Roue_ARD` (suffixe `_LOD0`, `_LOD1`… possible) ; leur position et
leur rayon sont lus dans le modèle.

### Pilote automatique

`/?auto=1` joue 5 secondes de commandes fixes et ignore le joueur, sauf pour le clip et le son. À la fin, le
résumé s'affiche et se lit dans `window.__AUTOPLAY__` : FPS médian, FPS des 5 % d'images les plus lentes,
erreurs console, plantes affichées, appels de dessin, pas simulés et état final de la voiture. Cet état est identique à chaque passage sur une même machine.

`npm run autoplay` émule le GPU : ses FPS n'ont pas de valeur. `npm run autoplay -- --gpu` ouvre une fenêtre et
mesure le vrai GPU.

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

## Niveaux

Un niveau est un fichier `games/<jeu>/public/level.json`. N'importe quel jeu le charge en un appel :

```ts
const level = await context.loadLevel('./level.json');

level.spawn;            // départ : position, rotation, heading
level.terrain;          // relief, avec height(x, z)
level.tagged('caisse'); // objets portant cette étiquette : { id, object, body }
level.track(vehicle.body);
level.onTrigger(({ trigger, entered }) => { /* un corps suivi entre dans une zone, ou en sort */ });
level.reset();          // chaque objet à sa place de départ
```

L'appel crée le terrain, les plantes, la lumière, les objets et leurs colliders. La physique est créée au besoin ;
pour en choisir la gravité, appeler `createPhysics` avant.

### Éditeur

`npm run dev`, puis ouvrir `/editor.html`. Il ouvre le `level.json` du jeu lancé, ou un niveau vide s'il n'existe pas.

| Action | Commande |
| --- | --- |
| Tourner, décaler, zoomer la vue | Glisser, clic droit, molette |
| Se déplacer | ZQSD, WASD ou flèches |
| Poignée : déplacer, tourner, échelle | T, R, E |
| Annuler, rétablir | Ctrl + Z, Ctrl + Maj + Z |
| Dupliquer, supprimer | Ctrl + D, Suppr |

- **Ajouter.** Chaque `.glb` du dossier `public/` a son bouton. L'objet se pose au centre de la vue et suit le relief quand on le glisse.
- **Tester le niveau.** Le vrai jeu s'ouvre dans la page avec le niveau en cours. Échap ou « Revenir à l'éditeur » l'arrête.
- **Exporter.** `level.json` est téléchargé et copié. Le placer dans `games/<jeu>/public/` ; l'éditeur n'écrit jamais dans le projet.
- **Préréglages.** En choisir un efface les réglages propres au niveau qu'il remplace ; la graine et le ciel restent.
- **Ce qu'il ne montre pas.** Les décors ajoutés par le code du jeu et ses effets d'image : ils apparaissent en testant.
  Le chemin est affiché, mais se modifie dans le fichier.

### Format

[`engine/level/level.schema.json`](engine/level/level.schema.json) décrit et borne chaque champ. Le moteur valide avec ce
même fichier, et un éditeur de code s'en sert pour l'autocomplétion grâce à la ligne `$schema`.

```json
{
  "version": 1,
  "name": "Mon niveau",
  "terrain": { "preset": "collines", "seed": 42, "amplitude": 12 },
  "vegetation": { "density": 0.8, "zones": [{ "id": "clairiere", "position": [0, 0], "radius": 20, "density": 0 }] },
  "lighting": { "preset": "midi", "sunElevation": 40 },
  "spawn": { "position": [0, 0, 0], "heading": 90 },
  "objects": [{ "id": "caisse-1", "asset": "./assets/crate.glb", "tag": "caisse", "position": [5, 0, 3], "rotation": [0, 45, 0], "mass": 25 }],
  "triggers": [{ "id": "arrivee", "shape": "box", "position": [20, 0, 0], "size": [8, 4, 2] }]
}
```

- **Hauteurs.** Le deuxième nombre d'une position est une hauteur **au-dessus du sol**, pas une altitude : changer de relief ne
  noie ni ne suspend rien.
- **Unités.** Mètres et degrés. `heading` : 0 vers +Z, 90 vers +X.
- **Préréglages.** Terrain : `steppe`, `plaine`, `collines`, `canyon`. Lumière : `soleil-rasant`, `midi`, `couvert`, `crepuscule`.
  Tout réglage écrit à côté passe devant.
- **Objets.** Avec `mass`, l'objet est mobile ; sans, il est fixe. `collider` : `auto`, `box`, `capsule` ou `none`.
- **Chemin.** `path` (facultatif) creuse une piste : `points`, `halfWidth`, `closed`.

Avec `npm run dev`, enregistrer le fichier met à jour le jeu et l'éditeur sans recharger la page ; seuls le chemin et la photo du
ciel la rechargent. Un fichier invalide est expliqué à l'écran, champ par champ, et la dernière version valide reste active.

## Physique, commandes, caméra et ressenti

Le contexte passé au jeu fournit ces briques. Le moteur les fait avancer lui-même au pas fixe, dans
cet ordre : commandes, `update` du jeu, physique, caméra. Le jeu n'a rien à synchroniser.

```ts
void startEngine(app, async (context) => {
  const { scene, feel } = context;
  const physics = await context.createPhysics({ gravity: -24 });
  const input = context.createInput({
    actions: {
      jump: { codes: ['Space'], pad: [0], touch: 'Saut' }, // `touch` : libellé du bouton à l'écran
      mute: { letter: 'm' },
    },
  });

  scene.add(new THREE.HemisphereLight('#ffffff', '#445566', 3), new THREE.GridHelper(20, 20));
  physics.add({
    type: 'fixed', // sol : dessus en y = 0
    collider: { shape: 'box', center: { x: 0, y: -0.5, z: 0 }, size: { x: 20, y: 1, z: 20 } },
  });

  const crate = await loadAsset('./assets/crate.glb');
  crate.object.position.y = 4;
  scene.add(crate.object);
  const body = physics.add({ type: 'dynamic', collider: crate.collider, object: crate.object });
  body.onImpact(({ speed }) => {
    if (speed > 8) {
      feel.hitstop(50);          // ms, 30 à 60 en général
      feel.screenShake(0.6, 300); // intensité de 0 à 1, durée en ms
    }
  });

  const rig = context.createCameraRig({ mode: 'tps', target: () => ({ position: body.position }) });

  return {
    update() {
      rig.look(input.look.x, input.look.y);
      if (input.wasPressed('jump')) body.applyImpulse({ x: 0, y: 200, z: 0 });
      // input.move : x vers la droite, y vers l'avant, longueur de 0 à 1
    },
  };
});
```

- **Clavier.** `codes` désigne une position : `KeyW` est Z en AZERTY et W en QWERTY. `letter` désigne la
  lettre imprimée. ZQSD, WASD, flèches, stick gauche, croix et joystick tactile alimentent `input.move`.
- **Caméras.** `tps`, `topdown` et `chase` : changer `rig.mode` suffit, la transition est automatique.
  `rig.tune(mode, { distance, pitch, fov, followHz… })` règle un preset.
- **Hitstop.** Il gèle toute la simulation sans rattrapage ; l'image, elle, continue de trembler.
- **Secousse.** Réduite à 30 % si le système demande de limiter les animations.
- **Son.** `feel.audio` se débloque au premier geste ; un son demandé avant est ignoré. `tone()`
  synthétise un son de prototype, `load()` et `play()` lisent un fichier.
- **Interface.** Ajouter le HTML du jeu dans `context.overlay`, avec `pointer-events: auto` sur les boutons.
- **Poids.** Rapier pèse 4,3 Mo (1,7 Mo compressé), dans un fichier à part. Un jeu sans `createPhysics`
  démarre sans lui, mais le service worker le télécharge ensuite en arrière-plan pour le mode hors ligne.

### Rendu

```ts
const hdri = await loadHdri('./hdri/quarry_01_1k.hdr'); // facultatif : sans lui, le ciel est calculé
const atmosphere = context.createAtmosphere({ sunElevation: 10, sunAzimuth: 60 }, hdri); // degrés
const image = context.createPostProcess({ exposure: 0.9, motionBlur: 0.5 });
atmosphere.tune({ visibility: 300 }); // tout se règle à chaud
```

- **Éclairage par HDRI.** Le ciel, les reflets, la lumière ambiante et la brume viennent du panorama. Il est tourné et étiré
  pour que son soleil tombe à l'endroit réglé ; la lumière directe et ses ombres remplacent le soleil de la photo.
- **Brume.** Elle stagne au sol sur `hazeHeight` mètres et laisse dépasser les sommets.
- **Matières.** `createSurfaceMaterial` donne à un objet une normale, une rugosité et des creux, projetés sans
  coordonnées UV : `rock`, `soil`, `wood`, `metal` ou `grain`. Vernis (`clearcoat`) et poussière (`dust`) en option.
  `applySurfaces` fait de même sur un `.glb`, matériau par matériau, en gardant ses textures.
- **Image.** Occlusion ambiante, ombres de contact, reflets de la scène, anticrénelage temporel, flou de mouvement, halo,
  netteté, rendu cinéma (`aces`, `agx` ou `neutral`), contraste, saturation, vignettage et grain. Réglages :
  `PostProcessSettings`. Le flou de mouvement est coupé si le système demande de limiter les animations.
- **Voiles transparents.** Appeler `keepScreenData(material)` sur une fumée ou une ombre peinte, sinon elle
  fausse l'occlusion et le flou de ce qu'elle recouvre.
- **Canvas.** Avec `createPostProcess`, passer `{ antialias: false }` à `startEngine` : la chaîne a son propre anticrénelage.

| Palier | Ombres (par cascade, 2 cascades) | Portée | Occlusion, contact | Reflets de la scène | Flou de mouvement | Anticrénelage |
| --- | --- | --- | --- | --- | --- | --- |
| `low` | 1024 px, bords nets | 45 m | non | non | non | non |
| `medium` | 2048 px, bords doux | 80 m | 8 et 6 échantillons | non | 6 échantillons | temporel |
| `high` | 4096 px, bords doux | 140 m | 16 et 12 échantillons | oui | 10 échantillons | temporel |

Le palier `low` garde l'éclairage HDRI, les matières et le rendu cinéma, mais pas les autres effets d'image.

`Puffs` dessine poussière et fumée. `TSL` donne accès aux shaders de Three.js pour les matériaux du jeu.

### Terrain et végétation

```ts
const physics = await context.createPhysics(); // avant le terrain, pour qu'il ait un collider
const terrain = context.createTerrain({ settings: { seed: 7, amplitude: 9, maxSlope: 34 } });
const plants = context.createVegetation(terrain, { species: createSteppePlants() });

terrain.height(x, z);        // hauteur exacte du sol, pour poser un objet
plants.tune({ density: 0.5 }); // ne touche que les plantes
if (terrain.tune({ seed: 8 })) { /* nouveau relief et nouveau collider : replacer les objets ici */ }
```

- **Terrain.** Mêmes réglages, même relief. Le maillage, le collider et `height` lisent la même grille.
  L'herbe, la terre et la roche se répartissent selon la pente (`rockSlope`) et un bruit. Tous les réglages
  et leurs valeurs par défaut : `TERRAIN_DEFAULTS`.
- **Chemin.** L'option `path: { offset, halfWidth }` garde une piste roulante quelle que soit la graine :
  collines écartées, terre battue, ornières, aucune plante. `offset(x, z)` donne la distance à son axe.
- **Végétation.** Une espèce réunit au moins 2 modèles (niveaux de détail), un habitat (pente, altitude,
  distance au chemin, bosquets) et une part du budget. `clearings` garde des zones nues. Les plantes n'ont pas de collision.
- **Coût.** Un appel de dessin par espèce et par niveau de détail, plus les ombres des arbres et des buissons
  proches : 12 au plus dans la démo.
- **Compteurs.** `?debug` et `?auto=1` affichent les instances et les appels de dessin de l'image.

| Palier | Plafond de plantes affichées | Portée des plantes |
| --- | --- | --- |
| `low` | 2 000 | 60 % |
| `medium` | 6 000 | 80 % |
| `high` | 14 000 | 100 % (herbe 90 m, buissons 110 m, arbres 185 m) |

`density` va de 0 à 1. Le nombre affiché dépend de la vue : il reste en général sous le plafond.

### Véhicule et relief

Pour un relief sur mesure, sans `createTerrain` :

```ts
const terrain = { size: 200, segments: 100, height: (x, z) => Math.sin(x / 10) };
scene.add(new THREE.Mesh(createTerrainGeometry(terrain), material));
physics.addTerrain(terrain); // mêmes mailles que le visuel

const vehicle = physics.addVehicle({ body, wheels }); // roues : position, rayon, objet 3D à animer
vehicle.drive({ throttle: 1, steer: 0.2, handbrake: false }); // dans `update`
```

### Clip et pilote automatique

```ts
const recorder = context.createClipRecorder({ maxSeconds: 10 });
if (input.wasPressed('clip')) recorder.toggle(); // le fichier se télécharge à l'arrêt

context.createAutoplay({ // sans effet si l'URL ne contient pas ?auto=1
  seconds: 5,
  cues: [{ at: 0, move: { x: 0, y: 1 } }, { at: 3, hold: ['handbrake'] }],
});
```

Le clip contient l'image et le son du jeu, sans l'interface. Format WebM, ou MP4 si le navigateur ne sait pas
écrire de WebM. Il s'arrête aussi quand l'onglet est masqué.

### Réglages à chaud

`games/<jeu>/config.json` contient les réglages, `config.ts` leurs limites :

```ts
import { createConfig, field } from '@engine';
import raw from './config.json';

export const config = createConfig({ physics: { gravity: field.number(-100, 0) } }, raw);
config.watch(({ physics: { gravity } }) => { physics.gravity = gravity; });
```

Avec `npm run dev`, chaque enregistrement s'applique sans recharger la page. Une valeur invalide est
signalée à l'écran et les dernières valeurs valides restent actives. Le build fige les réglages.

`config.json` règle le ressenti du jeu (voiture, caméras, image, son, gravité) ; le monde se règle dans [`level.json`](#niveaux).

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
  l'option `collider`. À passer à `physics.add`.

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
- **Résolution adaptative.** Sous 50 FPS pendant une seconde, l'image est calculée jusqu'à 40 % plus petite dans chaque
  dimension, puis remonte quand c'est possible. Inactive en rendu émulé et pendant un clip.
- **WebGPU obligatoire.** Sans WebGPU, ou si le GPU est perdu en cours de jeu, un message s'affiche.
  Il n'y a pas de repli sur WebGL2.
- **HTTPS.** WebGPU et l'installation exigent HTTPS ou `localhost`. Une adresse du type
  `http://192.168.x.x` ne fonctionne donc pas depuis un téléphone.
- **FPS dans `verify`.** Le GPU y est émulé par le processeur : ce chiffre ne reflète pas les
  performances réelles.

## Crédits

Panorama `quarry_01` : [Poly Haven](https://polyhaven.com/a/quarry_01), licence CC0.
