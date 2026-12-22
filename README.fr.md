<h1 align="center">Sadcorp GameEngine</h1>

<p align="center">
  <strong>Crée de beaux jeux 3D qui démarrent dans un onglet de navigateur.</strong><br>
  Un moteur de jeu WebGPU en TypeScript, avec physique, mondes procéduraux et éditeur visuel de niveaux.
</p>

<p align="center"><a href="README.md">English</a> · <strong>Français</strong></p>

<p align="center">
  <a href="https://github.com/tsdiallo/Sadcorp_GameEngine/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/tsdiallo/Sadcorp_GameEngine/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/github/license/tsdiallo/Sadcorp_GameEngine?color=ffb454"></a>
  <a href="CONTRIBUTING.md"><img alt="PRs welcome" src="https://img.shields.io/badge/PRs-welcome-3fb950"></a>
  <a href="https://github.com/tsdiallo/Sadcorp_GameEngine/issues"><img alt="Open issues" src="https://img.shields.io/github/issues/tsdiallo/Sadcorp_GameEngine"></a>
  <a href="https://github.com/tsdiallo/Sadcorp_GameEngine/commits/main"><img alt="Last commit" src="https://img.shields.io/github/last-commit/tsdiallo/Sadcorp_GameEngine"></a>
  <a href="https://github.com/tsdiallo/Sadcorp_GameEngine/stargazers"><img alt="Stars" src="https://img.shields.io/github/stars/tsdiallo/Sadcorp_GameEngine?style=flat&color=ffb454"></a>
</p>
<p align="center">
  <img alt="WebGPU" src="https://img.shields.io/badge/WebGPU-005A9C?logo=webgpu&logoColor=white">
  <img alt="Three.js r188" src="https://img.shields.io/badge/Three.js-r188-black?logo=threedotjs">
  <img alt="TypeScript 7" src="https://img.shields.io/badge/TypeScript-7-3178C6?logo=typescript&logoColor=white">
  <img alt="Vite 8" src="https://img.shields.io/badge/Vite-8-646CFF?logo=vite&logoColor=white">
  <img alt="Rapier physics" src="https://img.shields.io/badge/Physics-Rapier-orange">
  <img alt="Installable PWA" src="https://img.shields.io/badge/PWA-offline-5A0FC8?logo=pwa&logoColor=white">
  <img alt="Node 22.18 or newer" src="https://img.shields.io/badge/Node-%E2%89%A5%2022.18-5FA04E?logo=nodedotjs&logoColor=white">
</p>

<p align="center"><img src="docs/images/rally.webp" alt="Une voiture de rallye traverse une savane au soleil rasant et frôle une pile de caisses" width="800"></p>

<p align="center">
  <a href="#démarrer">Démarrer</a> ·
  <a href="#ton-premier-jeu">Ton premier jeu</a> ·
  <a href="#éditeur-de-niveaux">Éditeur de niveaux</a> ·
  <a href="docs/guide.md">Guide</a> ·
  <a href="#feuille-de-route">Feuille de route</a> ·
  <a href="#contribuer">Contribuer</a>
</p>

Les collines, la piste, les plantes, la lumière et les caisses ci-dessus viennent toutes d'un seul `level.json` lisible. Change la graine, et tu obtiens un autre monde. N'importe quel jeu le charge en un appel.

## Pourquoi ce moteur

- **Rien à installer pour tes joueurs.** Un jeu est un lien. Il s'installe aussi sur PC et mobile, puis marche hors ligne.
- **Les données d'abord.** Niveaux et réglages sont du JSON simple, contrôlé par un schéma strict. Une personne, un script ou un agent IA peut les modifier, et chaque erreur est expliquée champ par champ.
- **De bonnes sensations dès le départ.** Arrêt sur impact, secousse d'écran, trois caméras, clavier, manette et tactile sont fournis.
- **Des preuves, pas des promesses.** Une commande joue le jeu et l'éditeur dans un vrai navigateur et compare leurs résultats.

## Fonctionnalités

| Domaine | Ce que tu obtiens |
| --- | --- |
| **Rendu** | WebGPU, éclairage HDRI, ombres en cascade, occlusion ambiante, ombres de contact, reflets de la scène, anticrénelage temporel, flou de mouvement, halo, rendu cinéma |
| **Mondes** | Terrain généré par une graine, avec pistes creusées dans le relief ; jusqu'à 14 000 plantes à l'écran en 15 appels de dessin au plus |
| **Physique** | Rapier (WebAssembly) à 60 Hz fixes, véhicules à suspension, colliders déduits de tes modèles |
| **Niveaux** | `level.json` versionné, 4 préréglages de terrain et 4 de lumière, zones de déclenchement, rechargement à chaud |
| **Commandes** | Clavier de toute disposition, manette, joystick et boutons à l'écran |
| **Assets** | Dépose un `.glb` : taille, orientation, niveaux de détail et collider sont gérés et contrôlés |
| **Outils** | Éditeur de niveaux, inspecteur d'assets, planches-contacts, pilote automatique, enregistreur de clips |
| **Paliers** | `low`, `medium` et `high`, choisis selon le GPU, et résolution adaptative |

## Démarrer

Il te faut [Node](https://nodejs.org) 22.18 ou plus récent et un [navigateur avec WebGPU](https://caniuse.com/webgpu).

```sh
git clone https://github.com/tsdiallo/Sadcorp_GameEngine.git
cd Sadcorp_GameEngine
npm install
npm run dev
```

Ouvre ensuite l'adresse affichée par Vite :

| Page | Contenu |
| --- | --- |
| `/` | La démo de rallye |
| `/editor.html` | L'éditeur de niveaux |
| `/studio.html` | Chambre Noire, l'inspecteur d'assets |
| `/?auto=1` | 5 secondes de pilote automatique, avec ses mesures |

Conduis avec ZQSD ou les flèches, frein à main sur Espace, caméras sur 1, 2 et 3, clip vidéo sur C.

## Ton premier jeu

Copie `games/sandbox-demo/` vers `games/mon-jeu/`, puis remplace son `main.ts`. Voici un jeu complet : pousse la caisse jusqu'à l'arrivée.

```ts
import { startEngine } from '@engine';

void startEngine(document.querySelector<HTMLElement>('#app')!, async (context) => {
  context.createPostProcess();
  const level = await context.loadLevel('./level.json');
  const player = level.tagged('player')[0]!.body!;
  const input = context.createInput({ actions: { jump: { codes: ['Space'], pad: [0], touch: 'Jump' } } });
  context.createCameraRig({ mode: 'tps', target: () => ({ position: player.position }) });

  level.track(player);
  level.onTrigger(({ trigger, entered }) => {
    if (trigger.id === 'goal' && entered) level.reset();
  });

  return {
    update() {
      const { x, y } = input.move;
      player.applyImpulse({ x: -x * 12, y: input.wasPressed('jump') ? 150 : 0, z: y * 12 });
    },
  };
});
```

Et son monde, `public/level.json` :

```json
{
  "version": 1,
  "name": "My first level",
  "terrain": { "preset": "collines", "seed": 42 },
  "vegetation": { "density": 0.8 },
  "lighting": { "preset": "midi" },
  "spawn": { "position": [0, 0, 0] },
  "objects": [{ "id": "hero", "asset": "./assets/crate.glb", "tag": "player", "position": [0, 1, 0], "mass": 25 }],
  "triggers": [{ "id": "goal", "shape": "box", "position": [0, 0, 20], "size": [8, 4, 2] }]
}
```

Lance-le avec `GAME=mon-jeu npm run dev` (PowerShell : `$env:GAME='mon-jeu'; npm run dev`).

Les hauteurs se comptent **au-dessus du sol** : rien ne s'enfonce ni ne flotte quand tu changes de relief.

## Éditeur de niveaux

<p align="center"><img src="docs/images/editor.jpg" alt="L'éditeur de niveaux : une caisse sélectionnée avec sa poignée, la liste des objets et le panneau de réglages" width="800"></p>

Place tes modèles à la souris, choisis un relief et une lumière, puis clique sur **Tester le niveau** pour jouer au vrai jeu dans la page. **Exporter level.json** télécharge le fichier et le copie dans le presse-papiers.

<p align="center"><img src="docs/images/presets.jpg" alt="Quatre préréglages sur la même piste : plaine à midi, canyon au crépuscule, collines par temps couvert, steppe au soleil rasant" width="800"></p>

<p align="center"><em>Une piste, quatre préréglages. Seuls deux mots changent dans le fichier.</em></p>

## Comment tout s'assemble

```mermaid
flowchart LR
  editor["Éditeur de niveaux<br/>/editor.html"] -->|exporte| level[("level.json")]
  agent["Toi, un script ou un agent IA"] -->|modifie| level
  schema["level.schema.json"] -.->|valide| level
  level -->|"loadLevel()"| engine
  subgraph engine["engine/"]
    world["Terrain, plantes, lumière"]
    physics["Rapier, 60 Hz"]
    render["Rendu WebGPU"]
    input["Commandes, caméras, ressenti"]
  end
  engine -->|"@engine"| game["games/&lt;jeu&gt;/"]
```

| Dossier | Contenu |
| --- | --- |
| `engine/` | Le moteur, sans aucun code propre à un jeu |
| `games/` | Une application autonome par jeu |
| `editor/`, `studio/` | Outils de développement, jamais livrés aux joueurs |
| `scripts/`, `tools/` | Contrôles en ligne de commande et plugins Vite |
| `docs/` | [Le guide complet](docs/guide.md) |

Un jeu n'importe que `@engine`, et le moteur n'importe jamais un jeu. `npm run check:boundaries` le vérifie.

## Commandes

| Commande | Rôle |
| --- | --- |
| `npm run dev` | Serveur de développement, avec réglages et niveaux rechargés à chaud |
| `npm run build` | Contrôle des types, puis build de production dans `dist/` |
| `npm run preview` | Sert le build, pour essayer l'application installée |
| `npm test` | Tests unitaires |
| `npm run verify` | Tout : isolation, tests, build, puis le jeu et l'éditeur dans un vrai navigateur (environ 10 minutes sans GPU) |
| `npm run check-asset -- modele.glb` | Rapport JSON sur un modèle |
| `npm run contact-sheet -- modele.glb` | Six vues d'un modèle dans un PNG |
| `npm run autoplay -- --gpu` | Mesure les images par seconde sur ton GPU |

## Feuille de route

Le projet est jeune : aucune version n'est encore publiée et l'API peut changer. Ce sont des idées, pas des promesses. Prends-en une, ou [propose la tienne](https://github.com/tsdiallo/Sadcorp_GameEngine/issues/new/choose).

- [ ] Démo jouable en ligne
- [ ] Guide et éditeur en anglais
- [ ] Dessiner et modifier la piste dans l'éditeur
- [ ] Plus d'espèces végétales et de milieux
- [ ] Un deuxième jeu de démonstration, à pied
- [ ] Mesures sur de vrais téléphones et de vraies cartes graphiques

## Contribuer

**Tout le monde est bienvenu, quel que soit son niveau.** Pas besoin de connaître WebGPU pour aider :

- **Essaie-le** sur ton ordinateur ou ton téléphone et dis-nous comment il tourne. Nous avons peu de mesures sur du vrai matériel : chaque retour compte.
- **Traduis** le guide ou l'éditeur en anglais.
- **Crée un petit jeu** et raconte où tu as bloqué.
- **Écris du code** : un préréglage de terrain tient en quelques nombres, idéal pour une première pull request.

Le [guide de contribution](CONTRIBUTING.md) t'accompagne du premier clone à la pull request. Tu peux écrire en français ou en anglais. Lis aussi notre [code de conduite](CODE_OF_CONDUCT.md).

Si le projet te plaît, une étoile aide d'autres personnes à le trouver.

<a href="https://github.com/tsdiallo/Sadcorp_GameEngine/graphs/contributors"><img alt="Contributeurs" src="https://contrib.rocks/image?repo=tsdiallo/Sadcorp_GameEngine"></a>

## Questions fréquentes

<details>
<summary><strong>La page dit que WebGPU est indisponible. Que faire ?</strong></summary>

Mets à jour ton navigateur et ton pilote graphique, puis vérifie la [compatibilité](https://caniuse.com/webgpu). Il n'y a pas de repli sur WebGL.
</details>

<details>
<summary><strong>Rien ne démarre sur mon téléphone par le réseau local.</strong></summary>

WebGPU exige HTTPS ou `localhost`. Une adresse du type `http://192.168.x.x` ne peut pas marcher : sers le build en HTTPS.
</details>

<details>
<summary><strong>C'est lent. Comment baisser la qualité ?</strong></summary>

Ajoute `?quality=low` à l'adresse, et `&debug` pour voir les images par seconde. Si ton GPU a reçu le mauvais palier, ouvre une issue.
</details>

<details>
<summary><strong>Puis-je vendre un jeu créé avec ce moteur ?</strong></summary>

Oui. La licence MIT permet l'usage commercial, à condition de garder la mention de copyright.
</details>

## Crédits

Construit sur [Three.js](https://threejs.org), [Rapier](https://rapier.rs) et [Vite](https://vite.dev). Le panorama `quarry_01` vient de [Poly Haven](https://polyhaven.com/a/quarry_01), licence CC0.

## Licence

[MIT](LICENSE) © Thierno Sadou Diallo
