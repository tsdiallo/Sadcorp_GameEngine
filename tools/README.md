# Lumière précalculée et comparaison avec Cycles

Outils **facultatifs**, à lancer sur ton PC. Le jeu et `npm run verify` n'ont jamais besoin de Blender.

![Le même stand sans lightmap, avec, et rendu par Cycles](../docs/images/lightmap.jpg)

*Dans la Chambre Noire, éclairage `golden`, sans effets d'image. Écart avec Cycles : 22,9 dB sans lightmap, 35 dB avec.*

## Installer

1. [Python 3](https://www.python.org/downloads/), puis `python -m pip install -r tools/requirements.txt`, pour comparer des images.
2. [Blender](https://www.blender.org/download/) 4.2 ou plus récent, pour calculer la lumière. Il est trouvé tout seul s'il est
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
