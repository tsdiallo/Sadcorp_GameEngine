"""Convertit une bibliothèque .blend CC0 en modèles .glb prêts pour le jeu, avec vignettes et catalogue.

    npm run import-library -- --input "D:/Blender/charge" --dry-run
    blender --background --python tools/import_blender_library.py -- --input "D:/Blender/charge"

Chaque asset est converti dans un Blender séparé, surveillé, puis fermé : la mémoire est rendue à chaque fois, et un
fichier qui fait planter Blender n'arrête pas l'import. Mode d'emploi : tools/README.md.
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import tomllib
import unicodedata
import warnings
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parent
sys.path.insert(0, str(TOOLS))  # Lancé par Blender, Python ne cherche pas à côté du script.
from blender_process import EXIT_NO_BLENDER, GB, Refused, find_blender, memory_status, run_watched  # noqa: E402

MIN_BLENDER = (5, 3)
JOB = "SADCORP_IMPORT_JOB"
DEFAULT_INPUT = ROOT / "assets" / "blend"
SIZES = (128, 256, 512, 1024)
#: Budget de `npm run check-asset`.
MAX_TRIANGLES = 50_000
#: Un asset bloqué ne doit pas retenir toute la nuit les suivants.
TIMEOUT = 45 * 60
NO_FOLDER = "00000000-0000-0000-0000-000000000000"

NO_BLENDER = """Blender 5.3 ou plus récent n'est pas installé, ou pas trouvé. Rien n'a été modifié.
  1. Installe-le depuis https://www.blender.org/download/.
  2. Relance la commande. S'il n'est toujours pas trouvé, ajoute --blender "chemin/vers/blender".
Le jeu et l'éditeur n'en ont pas besoin : ils gardent les modèles déjà présents."""


def say(text):
    """Le rapport JSON a la sortie standard pour lui seul."""
    print(text, file=sys.stderr, flush=True)


# --- Réglages -------------------------------------------------------------------------------------


def parse_options(argv):
    parser = argparse.ArgumentParser(prog="import-library", description="Convertit une bibliothèque .blend CC0 en .glb prêts pour le jeu.")
    parser.add_argument("--input", type=Path, help="dossier de la bibliothèque (assets/blend par défaut)")
    parser.add_argument("--out", type=Path, help="dossier de sortie, assets/library/<nom> (nom du dossier source par défaut)")
    parser.add_argument("--dry-run", action="store_true", help="liste ce qui serait importé, sans rien écrire")
    parser.add_argument("--limit", type=int, default=5, help="nouveaux assets à convertir cette fois (5 par défaut, 0 : tous)")
    parser.add_argument("--only", metavar="TEXTE", help="seulement les assets dont le nom, la catégorie ou un tag contient ce texte")
    parser.add_argument("--force", action="store_true", help="reconvertit aussi les assets déjà importés")
    parser.add_argument("--tex-size", type=int, default=1024, help="côté des textures en pixels (1024 par défaut et au plus)")
    parser.add_argument("--triangles", type=int, default=20_000, help=f"triangles au plus par modèle (20000 par défaut, {MAX_TRIANGLES} au plus)")
    parser.add_argument("--format", choices=("webp", "png"), default="webp", help="format des textures")
    parser.add_argument("--license", default="CC0-1.0", help="licence des assets qui n'en indiquent pas (CC0-1.0 par défaut)")
    parser.add_argument("--device", choices=("auto", "cpu", "gpu"), default="auto")
    parser.add_argument("--ram", type=float, default=8, help="budget mémoire en Go : Blender est arrêté au-delà (8 par défaut)")
    parser.add_argument("--blender", help="chemin de Blender, s'il n'est pas trouvé tout seul")
    options = parser.parse_args(argv)
    if options.tex_size not in SIZES:
        raise Refused(f"Textures de {options.tex_size} px refusées. Au choix : {', '.join(map(str, SIZES))}.")
    if not 100 <= options.triangles <= MAX_TRIANGLES:
        raise Refused(f"{options.triangles} triangles refusés : de 100 à {MAX_TRIANGLES}, le budget de « npm run check-asset ».")
    if options.limit < 0:
        raise Refused("--limit attend un nombre positif, ou 0 pour tout importer.")
    if options.ram <= 0:
        raise Refused("--ram attend un nombre de Go positif.")
    if not is_cc0(options.license):
        raise Refused(f"Licence {options.license} refusée : cet outil n'importe que des assets CC0.")
    if options.input and not options.input.is_dir():
        raise Refused(f"Dossier introuvable : {options.input}")
    options.input = (options.input or DEFAULT_INPUT).resolve()
    options.out = (options.out or ROOT / "assets" / "library" / slugify(options.input.name)).resolve()
    if options.out.parent.name != "library" or options.out.name != slugify(options.out.name):
        raise Refused("--out attend un dossier assets/library/<nom>, avec un nom en minuscules, chiffres et tirets.")
    memory = memory_status()
    options.budget = min(options.ram * GB, memory[0] * 0.6) if memory else options.ram * GB
    return options


def slugify(text):
    """« Vieille Caisse (2) » → « vieille-caisse-2 »."""
    plain = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "-", plain).strip("-") or "asset"


def is_cc0(text):
    return re.sub(r"[^a-z0-9]", "", text.lower().removeprefix("spdx:")) in ("cc0", "cc010", "cc0universal", "cc010universal", "publicdomain")


# --- Lecture de la bibliothèque -------------------------------------------------------------------


def find_files(folder):
    """Fichiers .blend, sans les copies de sauvegarde (.blend1)."""
    return sorted(path.relative_to(folder).as_posix() for path in folder.rglob("*.blend") if path.is_file())


def read_catalogs(folder):
    """Catalogues de Blender : {identifiant: « Dossier/Sous-dossier »}."""
    catalogs = {}
    for path in folder.rglob("blender_assets.cats.txt"):
        for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
            parts = line.strip().split(":")
            if len(parts) >= 2 and re.fullmatch(r"[0-9a-fA-F-]{36}", parts[0]):
                catalogs[parts[0].lower()] = parts[1]
    return catalogs


def read_library_license(folder):
    """Licence annoncée par une extension Blender dans blender_manifest.toml, ou None."""
    try:
        found = tomllib.loads((folder / "blender_manifest.toml").read_text(encoding="utf-8")).get("license")
    except (OSError, ValueError):
        return None
    return " ".join(found) if isinstance(found, list) else found


def classify(asset, catalogs):
    """Catégorie et tags : d'après le catalogue de Blender, sinon le dossier du fichier."""
    path = catalogs.get(asset["catalog"].lower()) if asset["catalog"] != NO_FOLDER else None
    parts = [part.strip() for part in (path or str(Path(asset["file"]).parent.as_posix())).split("/") if part.strip(" .")]
    category = parts[0] if parts else "Divers"
    tags = list(dict.fromkeys([*parts[1:], *asset["tags"]]))
    return category, tags


def blender_job(command, options, job, log):
    """Confie un travail à un Blender séparé. Retourne ses étapes, et l'erreur qui l'a arrêté ou None."""
    with tempfile.TemporaryDirectory(prefix="import-") as folder:
        order, events = Path(folder) / "job.json", Path(folder) / "events.jsonl"
        events.touch()
        order.write_text(json.dumps({"input": str(options.input), "events": str(events), **job}), encoding="utf-8")
        with open(log, "a", encoding="utf-8") as output:
            try:
                run_watched(command, options.budget, {JOB: str(order)}, timeout=TIMEOUT, output=output)
                error = None
            except Refused as refusal:
                error = str(refusal).replace(" Son message est plus haut.", "")
        return [json.loads(line) for line in events.read_text(encoding="utf-8").splitlines() if line.endswith("}")], error


def scan(command, options, files, log):
    """
    Inventaire de tous les fichiers. Si Blender s'arrête net, l'asset en cours est mis de côté et le fichier repris :
    un seul asset abîmé ne cache pas les autres.
    """
    assets, done, failures, skip = [], [], [], []
    left = list(files)
    while left:
        say(f"  Lecture de {len(left)} fichier(s) .blend…")
        events, error = blender_job(command, options, {"files": left, "skip": skip}, log)
        found, at = [], None
        for event in events:
            at = event.get("at", at)
            if "asset" in event:
                found.append(event["asset"])
            if "done" in event:
                done.append(event["done"])
                if "error" in event["done"]:
                    failures.append({"file": event["done"]["file"], "name": None, "message": f"fichier illisible : {event['done']['error']}"})
                assets += found
                left.remove(event["done"]["file"])
                found, at = [], None
        if not error:
            break
        if at is None:
            raise Refused(f"{error}\n{tail(log)}")
        file, name = at
        failures.append({"file": file, "name": name, "message": error})
        if name is None:
            left.remove(file)
        else:
            skip.append(at)
    return assets, done, failures


def tail(log, lines=12):
    return "\n".join(Path(log).read_text(encoding="utf-8", errors="replace").splitlines()[-lines:])


def whole_files(done):
    """Une bibliothèque sans aucun asset marqué : chaque fichier devient un modèle."""
    return [
        {"file": entry["file"], "kind": "scenes", "name": Path(entry["file"]).stem, "catalog": NO_FOLDER, "tags": [], "license": "", "scale": entry["scale"], "warnings": []}
        for entry in done
        if entry["meshes"]
    ]


def sort_assets(options, found, done, failures):
    """Sépare ce qui s'importe de ce qui est exclu, et donne à chacun un identifiant stable."""
    catalogs, library_license = read_catalogs(options.input), read_library_license(options.input)
    ready, excluded, taken = [], [], set()
    if not any(entry["marked"] for entry in done) and not any(entry["name"] for entry in failures):
        found = whole_files(done)
    for asset in sorted(found, key=lambda entry: (entry["file"], entry["name"], entry["kind"])):
        category, tags = classify(asset, catalogs)
        license_name = asset["license"] or library_license or options.license
        entry = {"name": asset["name"], "file": asset["file"], "category": category, "tags": tags}
        if not is_cc0(license_name):
            asset = {**asset, "problem": "license", "message": f"licence {license_name} : seuls les assets CC0 sont importés."}
        if asset.get("problem"):
            excluded.append({**entry, "reason": asset["problem"], "message": asset["message"]})
            continue
        slug = slugify(asset["name"])
        for candidate in (slug, f"{slug}-{slugify(Path(asset['file']).stem)}", *(f"{slug}-{number}" for number in range(2, 1000))):
            if candidate not in taken:
                slug = candidate
                break
        taken.add(slug)
        ready.append(
            {
                "id": f"{options.out.name}/{slug}",
                **entry,
                "license": "CC0-1.0",
                "sourceTriangles": asset.get("triangles"),
                "warnings": asset["warnings"] + ([] if asset["license"] or library_license else ["Licence absente du fichier : celle de --license est supposée."]),
                "source": asset,
                "slug": slug,
            }
        )
    for failure in failures:
        excluded.append({"name": failure["name"] or failure["file"], "file": failure["file"], "category": None, "tags": [], "reason": "unreadable", "message": failure["message"]})
    return ready, excluded


# --- Catalogue ------------------------------------------------------------------------------------


def catalog_path(options):
    return options.out.parent.parent / "catalog.json"


def read_catalog(path):
    try:
        catalog = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {"version": 1, "assets": []}
    except ValueError as error:
        raise Refused(f"{path} est illisible : {error}") from error
    if catalog.get("version") != 1 or not isinstance(catalog.get("assets"), list):
        raise Refused(f"{path} : version de catalogue non gérée.")
    return catalog


def write_catalog(path, entries):
    """Écriture en une fois : un arrêt brutal ne laisse jamais un catalogue à moitié écrit."""
    path.parent.mkdir(parents=True, exist_ok=True)
    lines = ",\n".join(f"    {json.dumps(entry, ensure_ascii=False)}" for entry in sorted(entries, key=lambda entry: entry["id"]))
    draft = path.with_suffix(".json.tmp")
    draft.write_text(f'{{\n  "version": 1,\n  "assets": [\n{lines}\n  ]\n}}\n', encoding="utf-8")
    os.replace(draft, path)


def is_imported(options, entry, catalog):
    known = any(other["id"] == entry["id"] for other in catalog["assets"])
    return known and all((options.out / f"{entry['slug']}{suffix}").is_file() for suffix in (".glb", ".png"))


# --- Conversion -----------------------------------------------------------------------------------


def check_asset(node, file):
    """Rapport de `npm run check-asset` : les mesures du catalogue sont celles du moteur."""
    result = subprocess.run([node, str(ROOT / "scripts" / "check-asset.mjs"), str(file)], capture_output=True, text=True, encoding="utf-8")
    try:
        return json.loads(result.stdout)
    except ValueError:
        raise Refused(f"check-asset n'a pas répondu : {result.stderr.strip()[-400:]}") from None


def import_asset(command, node, options, entry, log):
    """Convertit un asset, le contrôle, puis le range avec le reste. Rien n'arrive dans le projet s'il est refusé."""
    with tempfile.TemporaryDirectory(prefix="asset-") as folder:
        job = {
            "asset": entry["source"],
            "slug": entry["slug"],
            "out": folder,
            "size": options.tex_size,
            "triangles": options.triangles,
            "format": options.format,
            "device": options.device,
        }
        events, error = blender_job(command, options, job, log)
        result = next((event["result"] for event in events if "result" in event), None)
        if error or not result:
            raise Refused(next((event["error"] for event in events if "error" in event), error or "Blender n'a rien rendu."))
        model, picture = (Path(folder) / f"{entry['slug']}{suffix}" for suffix in (".glb", ".png"))
        report = check_asset(node, model)
        if report["status"] == "error":
            raise Refused("check-asset : " + " ".join(alert["message"] for alert in report["alerts"] if alert["level"] == "error"))
        options.out.mkdir(parents=True, exist_ok=True)
        for file in (model, picture):
            shutil.copyfile(file, options.out / file.name)
    base = f"./assets/library/{options.out.name}/{entry['slug']}"
    row = {
        "id": entry["id"],
        "name": entry["name"],
        "library": options.out.name,
        "license": entry["license"],
        "category": entry["category"],
        "tags": entry["tags"],
        "glb": f"{base}.glb",
        "thumbnail": f"{base}.png",
        "triangles": report["triangles"],
        "bytes": report["sizeBytes"],
        "bbox": report["bbox"],
    }
    notes = [*entry["warnings"], *result["warnings"], *(alert["message"] for alert in report["alerts"])]
    return row, {"checkAsset": report["status"], "triangles": report["triangles"], "bytes": report["sizeBytes"], "warnings": list(dict.fromkeys(notes))}


def matches(entry, text):
    return not text or any(text.lower() in value.lower() for value in (entry["name"], entry["category"], *entry["tags"]))


def main():
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace", line_buffering=True)
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else ([] if "bpy" in sys.modules else sys.argv[1:])
    options = parse_options(argv)
    files = find_files(options.input) if options.input.is_dir() else []
    report = {
        "version": 1,
        "dryRun": options.dry_run,
        "input": str(options.input),
        "library": options.out.name,
        "blender": None,
        "message": None,
        "summary": {"files": len(files), "assets": 0, "excluded": 0, "alreadyImported": 0, "imported": 0, "failed": 0, "remaining": 0, "notModels": 0},
        "categories": {},
        "assets": [],
        "excluded": [],
        "files": files,
    }
    summary = report["summary"]
    if not files:
        report["message"] = f"Aucun fichier .blend dans {options.input}. Place ta bibliothèque dans ce dossier, ou indique le sien avec --input."
        say(f"! {report['message']}")
        return report, 0

    blender = find_blender(options.blender, Path(__file__), MIN_BLENDER)
    if not blender:
        report["message"] = NO_BLENDER.splitlines()[0]
        if not options.dry_run:
            raise Refused(NO_BLENDER, EXIT_NO_BLENDER)
        say(f"! {NO_BLENDER}\nSans lui, le rapport ne donne que la liste des fichiers.")
        return report, 0
    report["blender"], command = blender
    node = shutil.which("node")
    if not node and not options.dry_run:
        raise Refused("Node.js est introuvable : il contrôle chaque modèle avec check-asset. Lance l'outil avec « npm run import-library ».")

    say(f"Bibliothèque « {options.out.name} » : {len(files)} fichier(s) .blend, avec {blender[0]}, {options.budget / GB:.1f} Go au plus")
    with tempfile.TemporaryDirectory(prefix="import-log-") as folder:
        log = Path(folder) / "blender.log"
        found, done, failures = scan(command, options, files, log)
        ready, report["excluded"] = sort_assets(options, found, done, failures)
        ready = [entry for entry in ready if matches(entry, options.only)]
        for entry in ready:
            report["categories"][entry["category"]] = report["categories"].get(entry["category"], 0) + 1

        path = catalog_path(options)
        catalog = read_catalog(path)
        waiting = [entry for entry in ready if options.force or not is_imported(options, entry, catalog)]
        chosen = waiting[: options.limit or None]
        for entry in ready:
            entry["status"] = "selected" if entry in chosen else "waiting" if entry in waiting else "already-imported"
        summary.update(assets=len(ready), excluded=len(report["excluded"]), alreadyImported=len(ready) - len(waiting), remaining=len(waiting) - len(chosen))
        summary["notModels"] = sum(entry["others"] for entry in done)  # Matières, mondes, pinceaux… marqués comme assets.
        for entry in report["excluded"]:
            say(f"  ! {entry['name']} ({entry['file']}) exclu : {entry['message']}")
        say(f"  {len(ready)} asset(s) importables, {len(report['excluded'])} exclu(s), {summary['alreadyImported']} déjà importé(s)")

        if not options.dry_run:
            for number, entry in enumerate(chosen, 1):
                say(f"  [{number}/{len(chosen)}] {entry['name']}…")
                try:
                    row, result = import_asset(command, node, options, entry, log)
                except Refused as error:
                    entry.update(status="failed", message=str(error))
                    summary["failed"] += 1
                    say(f"    ✗ {error}")
                    continue
                entry.update(status="imported", **result)
                summary["imported"] += 1
                # Un modèle retiré à la main du dossier quitte aussi le catalogue.
                kept = [
                    other
                    for other in read_catalog(path)["assets"]
                    if other["id"] != row["id"] and (other["library"] != row["library"] or (path.parent.parent / other["glb"]).is_file())
                ]
                write_catalog(path, [*kept, row])
                say(f"    ✓ {row['triangles']} triangles, {row['bytes'] / 1e6:.2f} Mo, check-asset : {result['checkAsset']}")
            saved = ROOT / "artifacts" / "import-library"
            saved.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(log, saved / f"{options.out.name}.log")
    report["assets"] = [{key: value for key, value in entry.items() if key not in ("source", "slug")} for entry in ready]
    if not options.dry_run:
        (saved / f"{options.out.name}.json").write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        if summary["remaining"]:
            say(f"  Il reste {summary['remaining']} asset(s) : relance la même commande pour continuer, ou ajoute --limit 0.")
    if options.dry_run:
        say("✓ Rien n'a été écrit (--dry-run)")
    else:
        failed = f", {summary['failed']} en échec : voir artifacts/import-library/{options.out.name}.log" if summary["failed"] else ""
        say(f"{'!' if failed else '✓'} {summary['imported']} asset(s) importé(s){failed}")
    return report, 1 if summary["failed"] else 0


def start():
    if JOB in os.environ:
        import bpy

        import blender_asset

        warnings.simplefilter("ignore", DeprecationWarning)
        return blender_asset.run_job(bpy, os.environ[JOB])
    try:
        report, code = main()
        print(json.dumps(report, indent=2, ensure_ascii=False), flush=True)
    except Refused as error:
        say(f"✗ {error}")
        code = error.code
    if "bpy" in sys.modules:
        os._exit(code)  # Dans Blender, `sys.exit` ne fixe pas toujours le code de sortie du processus.
    sys.exit(code)


if __name__ == "__main__":
    start()
