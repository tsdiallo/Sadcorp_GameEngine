# Outils Blender

Outils **facultatifs**, à lancer sur ton PC. Le jeu et `npm run verify` n'ont jamais besoin de Blender.

- [Importer une bibliothèque de modèles](#importer-une-bibliothèque-de-modèles) : des `.blend` CC0 vers l'éditeur.
- [Précalculer la lumière d'un décor](#précalculer-la-lumière-dun-décor), puis [la comparer avec Cycles](#mesurer-lécart-avec-cycles).

![Le même stand sans lightmap, avec, et rendu par Cycles](../docs/images/lightmap.jpg)

*Dans la Chambre Noire, éclairage `golden`, sans effets d'image. Écart avec Cycles : 22,9 dB sans lightmap, 35 dB avec.*

## Importer une bibliothèque de modèles

`npm run import-library` convertit un dossier de fichiers `.blend` libres de droits (CC0) en modèles `.glb` légers. Ils apparaissent
ensuite, avec leur vignette, dans `/editor.html` et `/studio.html`. Il faut Blender **5.3** ou plus récent.

### Exemple : *Charge*

1. Télécharge toi-même la bibliothèque et décompresse-la, par exemple dans `D:\Blender\charge`. L'outil ne télécharge rien.
2. Regarde ce qu'elle contient, sans rien écrire :

   ```sh
   npm run import-library -- --input "D:/Blender/charge" --dry-run
   ```

3. Convertis 5 modèles pour essayer. Relance la même commande pour les 5 suivants, ou ajoute `--limit 0` pour tout le reste :

   ```sh
   npm run import-library -- --input "D:/Blender/charge" --limit 5
   ```

4. Lance `npm run dev`, ouvre `/editor.html`, clique sur une vignette : le modèle se pose au centre de la vue.

Tu peux aussi copier la bibliothèque dans `assets/blend/`, que Git ignore, et te passer de `--input`.

### Ce que fait l'outil

- **Il lit les assets marqués** dans Blender, avec leurs catalogues : « Scrapyard/Assembled » donne la catégorie `Scrapyard` et le tag
  `Assembled`. Si aucun asset n'est marqué, chaque fichier devient un modèle.
- **Il convertit un modèle à la fois** : modificateurs et Geometry Nodes appliqués, matières procédurales calculées en textures
  (couleur, rugosité, métal, relief, lumière), triangles réduits, niveaux de détail, 1 unité = 1 m, base posée au sol.
- **Il contrôle chaque `.glb`** avec `check-asset`. Un modèle refusé n'entre pas dans le projet.
- **Il exclut, et dit pourquoi** : fumée, feu, VDB, fluides, particules, licences autres que CC0, fichiers illisibles.

Le rapport JSON sort seul sur la sortie standard ; une copie va dans `artifacts/import-library/`, avec le journal de Blender. Pour un
rapport propre dans un fichier : `npm run -s import-library -- --dry-run > rapport.json`.

| Option | Par défaut | Rôle |
| --- | --- | --- |
| `--input` | `assets/blend` | Dossier de la bibliothèque |
| `--out` | `assets/library/<nom du dossier>` | Dossier de sortie |
| `--limit` | 5 | Nouveaux modèles à convertir, 0 pour tous |
| `--only` | | Seulement ceux dont le nom, la catégorie ou un tag contient ce texte |
| `--force` | | Reconvertit aussi les modèles déjà importés |
| `--tex-size` | 1024 | Côté des textures : 128, 256, 512 ou 1024 |
| `--triangles` | 20000 | Maximum par modèle, jusqu'à 50000 |
| `--format` | `webp` | Ou `png` |
| `--ram` | 8 Go | Blender est arrêté au-delà, et l'import passe au modèle suivant. Jamais plus de 60 % du PC |
| `--license` | `CC0-1.0` | Licence supposée quand le fichier n'en indique pas. **Vérifie-la** sur la page de la bibliothèque |

Codes de sortie : 1 au moins un modèle a échoué, 2 réglage refusé, 3 Blender absent.

### Le catalogue

`assets/catalog.json` liste les modèles : nom, bibliothèque, licence, catégorie, tags, fichier, vignette, triangles, poids et dimensions.
L'outil le met à jour après chaque modèle, sans toucher aux autres bibliothèques. Pour retirer un modèle, supprime son `.glb` : il
disparaît des galeries. Les `.glb` et les vignettes se versionnent ; les `.blend` d'origine, jamais.

`npm run build` ne livre aux joueurs que les modèles posés dans `level.json` ou cités dans le code. S'il en manque un, le build
s'arrête et le nomme.

### Limites

- Le verre devient à demi transparent, sans réfraction. Les animations et les squelettes ne sont pas gardés.
- Tout un modèle partage une seule image : un très grand décor sera flou de près. Importe plutôt ses pièces.
- Des milliers de petites pièces emmêlées perdent leur finesse, même à 20 000 triangles. Monte `--triangles`.

## Installer

1. [Python 3](https://www.python.org/downloads/), puis `python -m pip install -r tools/requirements.txt`, pour comparer des images.
2. [Blender](https://www.blender.org/download/) 4.2 ou plus récent, pour calculer la lumière (5.3 pour importer une bibliothèque). Il est trouvé tout seul s'il est
   installé normalement ; sinon, ajoute `--blender "C:\chemin\blender.exe"`.

## Précalculer la lumière d'un décor

```sh
npm run bake -- decor.glb --light midi --dry-run   # contrôle les réglages et la mémoire, sans rien calculer
npm run bake -- decor.glb --light midi             # calcule
```

Trois fichiers arrivent à côté du modèle : `decor.baked.glb` (le modèle, avec les coordonnées de la lightmap),
`decor.lightmap.webp` et `decor.lightmap.json`. Le modèle d'origine n'est pas modifié. Il reste à l'écrire dans `level.json` :

```json
{ "id": "stand", "asset": "./assets/decor.glb", "lightmap": "./assets/decor.lightmap.json", "position": [5, 0, 3] }
```

Hors d'un niveau : `loadAsset('./assets/decor.glb', { lightmap: './assets/decor.lightmap.json' })`. Si un fichier manque ou ne se lit
pas, le moteur prévient dans la console, charge `decor.glb` et garde l'éclairage dynamique.

- **Lumières** : `soleil-rasant`, `midi`, `couvert`, `crepuscule` (jeu) ; `neutral`, `golden`, `noon` (Chambre Noire).
- **Niveau avec une photo du ciel ou ses propres réglages** : `npm run export-light -- games/<jeu>/public/level.json`, puis
  `--light artifacts/lights/<jeu>.json`.
- **Décor tourné dans le niveau** : donne le même angle avec `--heading`. Une lightmap ne vaut que pour une orientation et une lumière.
- **Ce qui est calculé** : la lumière du ciel, ses ombres et les rebonds. Le soleil direct, ses ombres et les reflets restent en temps réel.
- **À éviter** : un objet mobile (refusé dans `level.json`), un modèle avec squelette (refusé), un bake en `neutral` pour un jeu.

### Garde-fous pour un PC de 16 Go

| Réglage | Par défaut | Limite | Avec `--unlock` |
| --- | --- | --- | --- |
| `--resolution` | 512 | 1024 | 2048 |
| `--samples` | 64, plus débruitage | 64 | 256 |
| `--ram` | 6 Go | 60 % de la mémoire du PC | pareil |

Blender est arrêté s'il dépasse `--ram`, et rien n'est alors écrit. La carte graphique (NVIDIA, AMD, Intel, Apple) est choisie si elle
marche ; sinon, ou si elle échoue en route, le processeur prend le relais. Mesuré sur 4 cœurs sans carte graphique, pour le stand
d'exemple en 512 : 37 s et 0,7 Go.

Le script marche aussi avec `blender --background --python tools/bake_cycles.py -- decor.glb`, mais sans l'arrêt automatique.
Codes de sortie : 2 réglage refusé, 3 Blender absent, 4 mémoire.

## Mesurer l'écart avec Cycles

```sh
npm run visual-diff                                                   # stand d'exemple, sans Blender
npm run visual-diff -- decor.glb --light golden --render-reference    # ton décor, référence calculée par Blender
python tools/compare.py capture.png reference.png --out dossier       # deux images quelconques, même cadrage
```

`visual-diff` photographie le décor sans puis avec lightmap, avec la caméra de la référence, et écrit tout dans
`artifacts/visual-diff/`. Pour chaque image : `diff.png` (noir = identique, jaune = très différent) et `report.json`.

| Champ | Lecture |
| --- | --- |
| `psnr` | En dB, plus c'est haut mieux c'est. `null` : images identiques |
| `ssim` | De 0 à 1 : ressemblance des formes et des contrastes |
| `status` | `pass` à partir de 25 dB **et** 0,85, sinon `warn` (`--min-psnr`, `--min-ssim`) |

`warn` ne fait pas échouer la commande, sauf avec `--strict`. Un petit objet sur un grand fond uni obtient toujours un bon score :
regarde aussi `diff.png`.
