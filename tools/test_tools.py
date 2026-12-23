"""Contrôles de compare.py et des garde-fous de bake_cycles.py et import_blender_library.py. Blender n'est pas nécessaire.

    npm run test:tools
"""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bake_cycles  # noqa: E402
import blender_process  # noqa: E402
import compare  # noqa: E402
import import_blender_library as library  # noqa: E402

TOOLS = Path(__file__).resolve().parent
SHELTER = TOOLS / "samples" / "shelter.glb"


def run(script, *args, **env):
    command = [sys.executable, str(TOOLS / script), *map(str, args)]
    return subprocess.run(command, capture_output=True, text=True, encoding="utf-8", env={**os.environ, **env})


class Compare(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        ramp = numpy.linspace(0, 200, 96 * 64).reshape(64, 96)
        self.pixels = numpy.dstack([ramp, ramp[::-1], ramp]).astype(numpy.uint8)
        self.first = self.save("a.png", self.pixels)

    def save(self, name, pixels):
        path = self.folder / name
        Image.fromarray(pixels).save(path)
        return path

    def test_identical_images(self):
        report = compare.compare(self.first, self.first, self.folder / "out")
        self.assertEqual((report["status"], report["identical"], report["psnr"], report["ssim"]), ("pass", True, None, 1))
        self.assertEqual(numpy.asarray(Image.open(self.folder / "out" / "diff.png")).max(), 0)

    def test_known_psnr(self):
        # Écart constant de 10 : PSNR = 20 log10(255 / 10).
        second = self.save("b.png", self.pixels + 10)
        report = compare.compare(self.first, second, self.folder / "out")
        self.assertEqual(report["psnr"], 28.13)
        self.assertEqual((report["meanDifference"], report["brightness"]), (10, -10))

    def test_structure_matters(self):
        noise = numpy.random.default_rng(1).integers(0, 255, self.pixels.shape, dtype=numpy.uint8)
        report = compare.compare(self.first, self.save("b.png", noise), self.folder / "out")
        self.assertEqual(report["status"], "warn")
        self.assertLess(report["ssim"], 0.2)

    def test_command_line(self):
        second = self.save("b.png", 255 - self.pixels)
        out = self.folder / "out"
        result = run("compare.py", self.first, second, "--out", out)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), json.loads((out / "report.json").read_text(encoding="utf-8")))
        self.assertTrue((out / "diff.png").is_file())
        self.assertEqual(run("compare.py", self.first, second, "--out", out, "--strict").returncode, 1)

    def test_refusals(self):
        self.assertEqual(run("compare.py", self.first, self.folder / "absent.png", "--out", self.folder).returncode, 2)
        with self.assertRaisesRegex(compare.Refused, "Cadrages différents"):
            compare.compare(self.first, self.save("b.png", self.pixels[:32]), self.folder)

    def test_same_framing_at_another_size(self):
        half = self.save("b.png", self.pixels[::2, ::2])
        self.assertEqual(len(compare.compare(self.first, half, self.folder / "out")["notes"]), 1)


class BakeGuards(unittest.TestCase):
    def plan(self, *args):
        return bake_cycles.make_plan(bake_cycles.parse_options([str(SHELTER), *map(str, args)]))

    def refuse(self, message, *args, code=blender_process.EXIT_REFUSED):
        with self.assertRaisesRegex(bake_cycles.Refused, message) as caught:
            self.plan(*args)
        self.assertEqual(caught.exception.code, code)

    def test_defaults_fit_the_budget(self):
        plan = self.plan()
        self.assertLess(plan["estimate"], plan["budget"])
        self.assertEqual(plan["triangles"], 528)

    def test_limits(self):
        self.refuse("1024 au plus", "--resolution", 2048)
        self.refuse("Au choix", "--resolution", 1000)
        self.refuse("échantillons refusés", "--samples", 65)
        self.refuse("échantillons refusés", "--samples", 0)
        self.refuse("Lumière inconnue", "--light", "nuit")
        # Machine simulée : le résultat ne doit pas dépendre de la mémoire libre du PC qui lance les tests.
        gb = bake_cycles.GB
        with mock.patch.object(bake_cycles, "memory_status", return_value=(16 * gb, 16 * gb)):
            self.plan("--resolution", 2048, "--samples", 256, "--unlock")

    def test_memory(self):
        self.refuse("Baisse --resolution", "--ram", 0.5, code=blender_process.EXIT_MEMORY)
        gb = bake_cycles.GB
        with mock.patch.object(bake_cycles, "memory_status", return_value=(16 * gb, 0.5 * gb)):
            self.refuse("Ferme des applications", code=blender_process.EXIT_MEMORY)
        with mock.patch.object(bake_cycles, "memory_status", return_value=(8 * gb, 8 * gb)):
            self.assertAlmostEqual(self.plan()["budget"], 4.8 * gb)

    def test_greedy_blender_is_stopped(self):
        greedy = [sys.executable, "-c", "import time; data = b'x' * 300_000_000; time.sleep(30)"]
        with self.assertRaisesRegex(bake_cycles.Refused, "dépassé") as caught:
            bake_cycles.launch(greedy, [], {"budget": 150 * 1024**2})
        self.assertEqual(caught.exception.code, blender_process.EXIT_MEMORY)

    def test_bad_files(self):
        with self.assertRaisesRegex(bake_cycles.Refused, "introuvable"):
            bake_cycles.measure_glb(Path("absent.glb"))
        with self.assertRaisesRegex(bake_cycles.Refused, "n'est pas un .glb"):
            bake_cycles.measure_glb(Path(__file__))

    def test_dry_run(self):
        result = run("bake_cycles.py", SHELTER, "--dry-run")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Réglages valides", result.stdout)

    def test_missing_blender(self):
        result = run("bake_cycles.py", SHELTER, "--blender", "absent")
        self.assertEqual(result.returncode, blender_process.EXIT_NO_BLENDER)
        self.assertIn("Blender n'est pas installé", result.stderr)

    def test_every_light_is_readable(self):
        for path in bake_cycles.LIGHTS.glob("*.json"):
            light = bake_cycles.read_light(path.stem)[1]
            pixels = light["sky"]["width"] * light["sky"]["height"] * 3
            data = numpy.frombuffer(bake_cycles.base64.b64decode(light["sky"]["data"]), "<f2")
            self.assertEqual(len(data), pixels, path.name)
            self.assertTrue(numpy.isfinite(data).all() and data.min() >= 0 and data.max() > 0, path.name)


class ImportLibrary(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        self.input = self.folder / "charge"
        (self.input / "Scrapyard").mkdir(parents=True)
        for name in ("Scrapyard/barrel.blend", "Scrapyard/barrel.blend1", "fx.blend"):
            (self.input / name).write_bytes(b"BLENDER")
        self.out = self.folder / "assets" / "library" / "charge"

    def options(self, *more):
        return library.parse_options(["--input", str(self.input), "--out", str(self.out), *more])

    def asset(self, name, **more):
        return {"file": "Scrapyard/barrel.blend", "kind": "objects", "name": name, "catalog": library.NO_FOLDER, "tags": [], "license": "", "scale": 1, "triangles": 12, "warnings": [], **more}

    def test_dry_run_without_blender(self):
        result = run("import_blender_library.py", "--input", self.input, "--out", self.out, "--dry-run", "--blender", self.folder / "absent")
        report = json.loads(result.stdout)
        self.assertEqual((result.returncode, report["blender"], report["files"]), (0, None, ["Scrapyard/barrel.blend", "fx.blend"]))
        self.assertIn("https://www.blender.org/download/", result.stderr)
        self.assertFalse((self.folder / "assets").exists())

    def test_import_without_blender(self):
        result = run("import_blender_library.py", "--input", self.input, "--out", self.out, "--blender", self.folder / "absent")
        self.assertEqual((result.returncode, result.stdout), (blender_process.EXIT_NO_BLENDER, ""))
        self.assertFalse((self.folder / "assets").exists())

    def test_refused_settings(self):
        for wrong in (["--tex-size", "2048"], ["--triangles", "60000"], ["--limit", "-1"], ["--license", "CC-BY-4.0"], ["--out", str(self.folder / "ailleurs")]):
            with self.subTest(wrong), self.assertRaises(blender_process.Refused):
                self.options(*wrong)

    def test_sorting(self):
        identifier = "0a1b2c3d-0000-4000-8000-000000000001"
        (self.input / "blender_assets.cats.txt").write_text(f"VERSION 1\n{identifier}:Industrial/Pipes:Industrial-Pipes\n", encoding="utf-8")
        found = [
            self.asset("Bidon rouillé"),
            self.asset("Bidon rouille", license="CC0"),
            self.asset("Tuyau", catalog=identifier, tags=["métal"]),
            self.asset("Panneau", license="CC-BY-4.0"),
            self.asset("Fumée", problem="effect", message="volume"),
        ]
        ready, excluded = library.sort_assets(self.options(), found, [{"file": "fx.blend", "marked": 5, "meshes": 1, "scale": 1}], [])
        self.assertEqual({entry["name"]: (entry["id"], entry["category"], entry["tags"]) for entry in ready}, {
            "Bidon rouille": ("charge/bidon-rouille", "Scrapyard", []),
            "Bidon rouillé": ("charge/bidon-rouille-barrel", "Scrapyard", []),
            "Tuyau": ("charge/tuyau", "Industrial", ["Pipes", "métal"]),
        })
        self.assertEqual({entry["name"]: entry["reason"] for entry in excluded}, {"Panneau": "license", "Fumée": "effect"})

    def test_library_without_marked_assets(self):
        done = [{"file": "Scrapyard/barrel.blend", "marked": 0, "meshes": 2, "scale": 1}, {"file": "vide.blend", "marked": 0, "meshes": 0, "scale": 1}]
        ready, _ = library.sort_assets(self.options(), [], done, [{"file": "abime.blend", "name": None, "message": "illisible"}])
        self.assertEqual([entry["id"] for entry in ready], ["charge/barrel"])

    def test_scan_survives_a_crash(self):
        """Blender s'arrête net sur un asset : lui seul est écarté."""

        def blender(command, options, job, log):
            events = [{"at": ["a.blend", None]}]
            for name in ("Bon", "Fatal", "Dernier"):
                if ["a.blend", name] in job["skip"]:
                    continue
                events.append({"at": ["a.blend", name]})
                if name == "Fatal":
                    return events, "Blender s'est arrêté."
                events.append({"asset": self.asset(name)})
            return [*events, {"done": {"file": "a.blend", "marked": 3, "others": 0, "meshes": 0, "scale": 1}}], None

        with mock.patch.object(library, "blender_job", blender), mock.patch.object(library, "say"):
            assets, _, failures = library.scan([], self.options(), ["a.blend"], self.folder / "log")
        self.assertEqual(([asset["name"] for asset in assets], [failure["name"] for failure in failures]), (["Bon", "Dernier"], ["Fatal"]))

    def test_catalog_keeps_other_libraries(self):
        path = self.folder / "catalog.json"
        rows = [{"id": "b/x", "library": "b"}, {"id": "a/x", "library": "a"}]
        library.write_catalog(path, rows)
        self.assertEqual(library.read_catalog(path), {"version": 1, "assets": rows[::-1]})
        self.assertEqual([entry.name for entry in self.folder.glob("catalog*")], ["catalog.json"])
        path.write_text("{", encoding="utf-8")
        with self.assertRaises(blender_process.Refused):
            library.read_catalog(path)


if __name__ == "__main__":
    unittest.main()
