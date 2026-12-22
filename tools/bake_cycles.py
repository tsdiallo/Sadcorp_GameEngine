"""Précalcule la lumière d'un décor fixe avec Blender/Cycles, sans saturer un PC de 16 Go.

    python tools/bake_cycles.py decor.glb --light midi
    blender --background --python tools/bake_cycles.py -- decor.glb --light midi

La première forme trouve Blender, puis l'arrête s'il dépasse le budget mémoire : c'est la plus sûre.
Mode d'emploi : tools/README.md.
"""

import argparse
import base64
import ctypes
import glob
import importlib.util
import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import warnings
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
LIGHTS = TOOLS / "lights"
GB = 1024**3

EXIT_REFUSED = 2  # réglage ou fichier refusé
EXIT_NO_BLENDER = 3
EXIT_MEMORY = 4

SIZES = (128, 256, 512, 1024, 2048)
SAFE = {"resolution": 1024, "samples": 64}
UNLOCKED = {"resolution": 2048, "samples": 256}
MIN_BLENDER = (4, 2)
CHILD = "SADCORP_BAKE_CHILD"
LOD_NAME = re.compile(r"(?:^|[_\-. ])LOD_?(\d+)(?:\.\d+)?$", re.IGNORECASE)


class Refused(Exception):
    def __init__(self, message, code=EXIT_REFUSED):
        super().__init__(message)
        self.code = code


# --- Réglages et garde-fous : aucun besoin de Blender -------------------------------------------


def parse_options(argv):
    lights = sorted(path.stem for path in LIGHTS.glob("*.json"))
    parser = argparse.ArgumentParser(prog="bake_cycles.py", description="Précalcule la lumière d'un .glb fixe avec Blender/Cycles.")
    parser.add_argument("asset", type=Path, help="décor .glb, sans squelette")
    parser.add_argument("--light", default="midi", help=f"préréglage ({', '.join(lights)}) ou fichier .json exporté")
    parser.add_argument("--heading", type=float, default=0, help="rotation du décor dans le niveau, en degrés autour de la verticale")
    parser.add_argument("--resolution", type=int, default=512, help="côté de la lightmap en pixels (512 par défaut, 1024 au plus)")
    parser.add_argument("--samples", type=int, default=64, help="échantillons par pixel (64 par défaut et au plus)")
    parser.add_argument("--format", choices=("webp", "png"), default="webp")
    parser.add_argument("--out", type=Path, help="dossier de sortie (celui du .glb par défaut)")
    parser.add_argument("--device", choices=("auto", "cpu", "gpu"), default="auto")
    parser.add_argument("--ram", type=float, default=6, help="budget mémoire en Go : Blender est arrêté au-delà (6 par défaut)")
    parser.add_argument("--unlock", action="store_true", help=f"accepte jusqu'à {UNLOCKED['resolution']} px et {UNLOCKED['samples']} échantillons")
    parser.add_argument("--blender", help="chemin de Blender, s'il n'est pas trouvé tout seul")
    parser.add_argument("--reference", type=Path, metavar="IMAGE.png", help="rend l'image de référence au lieu d'une lightmap")
    parser.add_argument("--camera", type=Path, help="caméra .json écrite par « npm run visual-diff », pour --reference")
    parser.add_argument("--dry-run", action="store_true", help="contrôle les réglages et la mémoire, sans rien calculer")
    return parser.parse_args(argv)


def read_glb(path):
    """Contenu JSON et textures d'un .glb, pour estimer son poids sans l'ouvrir dans Blender."""
    if not path.is_file():
        raise Refused(f"Fichier introuvable : {path}")
    data = path.read_bytes()
    if len(data) < 20 or data[:4] != b"glTF":
        raise Refused(f"{path.name} n'est pas un .glb.")
    length = struct.unpack_from("<I", data, 12)[0]
    try:
        return json.loads(data[20 : 20 + length]), data[28 + length :]
    except ValueError as error:
        raise Refused(f"{path.name} est abîmé : {error}") from error


def image_pixels(data):
    """Nombre de pixels d'un PNG ou d'un JPEG. Dans le doute : 2048 × 2048."""
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        width, height = struct.unpack_from(">II", data, 16)
        return width * height
    at = 2
    while data[:2] == b"\xff\xd8" and at + 9 < len(data) and data[at] == 0xFF:
        if 0xC0 <= data[at + 1] <= 0xCF and data[at + 1] not in (0xC4, 0xC8, 0xCC):
            height, width = struct.unpack_from(">HH", data, at + 5)
            return width * height
        at += 2 + struct.unpack_from(">H", data, at + 2)[0]
    return 2048 * 2048


def measure_glb(path):
    gltf, binary = read_glb(path)
    if gltf.get("skins"):
        raise Refused(f"{path.name} a un squelette : la lumière précalculée ne convient qu'à un décor fixe.")
    accessors, views = gltf.get("accessors", []), gltf.get("bufferViews", [])
    triangles = 0
    for mesh in gltf.get("meshes", []):
        for part in mesh.get("primitives", []):
            index = part.get("indices", part.get("attributes", {}).get("POSITION"))
            triangles += accessors[index]["count"] // 3 if index is not None else 0
    if triangles == 0:
        raise Refused(f"{path.name} ne contient aucun triangle.")
    pixels = 0
    for image in gltf.get("images", []):
        view = views[image["bufferView"]] if "bufferView" in image else None
        start = view.get("byteOffset", 0) if view else 0
        pixels += image_pixels(binary[start : start + view["byteLength"]] if view else b"")
    return triangles, pixels


def read_light(name):
    path = Path(name) if name.endswith(".json") else LIGHTS / f"{name}.json"
    if not path.is_file():
        known = ", ".join(sorted(entry.stem for entry in LIGHTS.glob("*.json")))
        raise Refused(f"Lumière inconnue : {name}. Au choix : {known}, ou un fichier .json écrit par « npm run export-light ».")
    light = json.loads(path.read_text(encoding="utf-8"))
    if light.get("version") != 1:
        raise Refused(f"{path.name} : version de lumière non gérée. Relance « npm run export-light ».")
    return path.stem, light


def memory_status():
    """(mémoire totale, mémoire libre) en octets, ou None si le système ne le dit pas."""
    if sys.platform == "win32":

        class Status(ctypes.Structure):
            _fields_ = [("length", ctypes.c_ulong), ("load", ctypes.c_ulong)] + [
                (name, ctypes.c_ulonglong) for name in ("total", "free", "page", "free_page", "virtual", "free_virtual", "extended")
            ]

        status = Status(length=ctypes.sizeof(Status))
        if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
            return status.total, status.free
    elif os.path.exists("/proc/meminfo"):
        fields = dict(line.split(":") for line in Path("/proc/meminfo").read_text().splitlines())
        return tuple(int(fields[name].split()[0]) * 1024 for name in ("MemTotal", "MemAvailable"))
    return None


def make_plan(options):
    """Vérifie tout ce qui peut l'être avant de lancer Blender."""
    limits = UNLOCKED if options.unlock else SAFE
    hint = "" if options.unlock else " (--unlock pour aller plus loin, si ta machine suit)"
    if options.resolution not in SIZES:
        raise Refused(f"Résolution {options.resolution} refusée. Au choix : {', '.join(map(str, SIZES))}.")
    if options.resolution > limits["resolution"]:
        raise Refused(f"Résolution {options.resolution} refusée : {limits['resolution']} au plus{hint}.")
    if not 1 <= options.samples <= limits["samples"]:
        raise Refused(f"{options.samples} échantillons refusés : de 1 à {limits['samples']}{hint}.")
    if options.ram <= 0:
        raise Refused("--ram attend un nombre de Go positif.")
    if options.reference and not options.camera:
        raise Refused("--reference a besoin de --camera. Le plus simple : npm run visual-diff -- --render-reference")
    if options.camera and not options.camera.is_file():
        raise Refused(f"Caméra introuvable : {options.camera}")

    triangles, texture_pixels = measure_glb(options.asset)
    light_name, light = read_light(options.light)
    if options.reference:
        width, height = json.loads(options.camera.read_text(encoding="utf-8"))["size"]
        if width * height > UNLOCKED["resolution"] ** 2:
            raise Refused(f"Image de référence trop grande : {width} × {height}.")
        pixels = width * height
    else:
        pixels = options.resolution**2
    # Socle de Blender, puis tampons par pixel, géométrie et textures. Large exprès : 0,7 Go mesurés pour 1,6 prévus en 1024.
    estimate = 0.7 * GB + pixels * 900 + triangles * 700 + texture_pixels * 8
    budget = options.ram * GB
    memory = memory_status()
    if memory and budget > memory[0] * 0.6:
        budget = memory[0] * 0.6
    if estimate > budget:
        raise Refused(
            f"Il faudrait environ {estimate / GB:.1f} Go, pour un budget de {budget / GB:.1f} Go. Baisse --resolution, ou allège le modèle.",
            EXIT_MEMORY,
        )
    if memory and estimate > memory[1]:
        raise Refused(f"Il faudrait environ {estimate / GB:.1f} Go et il en reste {memory[1] / GB:.1f} de libres. Ferme des applications.", EXIT_MEMORY)
    return {
        "triangles": triangles,
        "light_name": light_name,
        "light": light,
        "estimate": estimate,
        "budget": budget,
        "memory": memory,
        "pixels": pixels,
    }


def print_plan(options, plan):
    kind = "Image de référence" if options.reference else "Lightmap"
    size = f"{plan['pixels']} pixels" if options.reference else f"{options.resolution} × {options.resolution}, {options.format}"
    print(f"{kind} de {options.asset.name} ({plan['triangles']} triangles)")
    print(f"  Lumière      {plan['light_name']}")
    print(f"  Taille       {size}")
    print(f"  Échantillons {options.samples}, avec débruitage et calcul par tuiles")
    free = f", {plan['memory'][1] / GB:.1f} Go libres" if plan["memory"] else ""
    print(f"  Mémoire      {plan['estimate'] / GB:.1f} Go estimés, budget de {plan['budget'] / GB:.1f} Go{free}")


# --- Lancement et surveillance de Blender ---------------------------------------------------------


def find_blender(wanted):
    """Commande qui ouvre Blender sans fenêtre sur ce script, ou None."""
    candidates = [wanted] if wanted else [os.environ.get("BLENDER"), shutil.which("blender")]
    if not wanted and sys.platform == "win32":
        for root in filter(None, (os.environ.get("ProgramFiles"), os.environ.get("ProgramFiles(x86)"))):
            candidates += sorted(glob.glob(rf"{root}\Blender Foundation\Blender *\blender.exe"), reverse=True)
            candidates.append(rf"{root}\Steam\steamapps\common\Blender\blender.exe")
    if not wanted and sys.platform == "darwin":
        candidates.append("/Applications/Blender.app/Contents/MacOS/Blender")
    for path in filter(None, candidates):
        if not os.path.isfile(path):
            continue
        try:
            text = subprocess.run([path, "--version"], capture_output=True, text=True, timeout=120).stdout
        except (OSError, subprocess.SubprocessError):
            continue
        version = re.search(r"Blender (\d+)\.(\d+)", text)
        if version and tuple(map(int, version.groups())) >= MIN_BLENDER:
            name = f"Blender {version[1]}.{version[2]} ({path})"
            return name, [path, "--background", "--factory-startup", "--python-exit-code", "1", "--python", str(Path(__file__).resolve()), "--"]
        if version:
            print(f"! Blender {version[1]}.{version[2]} ignoré : il faut {MIN_BLENDER[0]}.{MIN_BLENDER[1]} ou plus récent ({path})")
    if not wanted and importlib.util.find_spec("bpy"):
        return "Blender, installé comme module Python", [sys.executable, str(Path(__file__).resolve()), "--"]
    return None


NO_BLENDER = """Blender n'est pas installé, ou pas trouvé.
  1. Installe-le depuis https://www.blender.org/download/ (4.2 ou plus récent).
  2. Relance la commande. S'il n'est toujours pas trouvé, ajoute --blender "chemin/vers/blender".
Le jeu n'en a pas besoin : sans lumière précalculée, il garde son éclairage dynamique."""


def process_memory(process):
    """Mémoire occupée par un processus, en octets. 0 si le système ne le dit pas."""
    try:
        if sys.platform == "win32":

            class Counters(ctypes.Structure):
                _fields_ = [("size", ctypes.c_ulong), ("faults", ctypes.c_ulong)] + [
                    (name, ctypes.c_size_t)
                    for name in ("peak", "current", "a", "b", "c", "d", "pagefile", "peak_pagefile")
                ]

            counters = Counters(size=ctypes.sizeof(Counters))
            handle = ctypes.c_void_p(int(process._handle))
            ok = ctypes.windll.kernel32.K32GetProcessMemoryInfo(handle, ctypes.byref(counters), counters.size)
            return max(counters.current, counters.pagefile) if ok else 0
        if os.path.exists(f"/proc/{process.pid}/status"):
            found = re.search(r"VmRSS:\s+(\d+)", Path(f"/proc/{process.pid}/status").read_text())
            return int(found[1]) * 1024 if found else 0
        text = subprocess.run(["ps", "-o", "rss=", "-p", str(process.pid)], capture_output=True, text=True).stdout
        return int(text or 0) * 1024
    except (OSError, ValueError):
        return 0


def launch(command, argv, plan):
    """Lance Blender et l'arrête s'il dépasse le budget : un PC qui sature devient inutilisable."""
    with tempfile.TemporaryDirectory(prefix="bake-") as folder:  # Vidé même si Blender est arrêté net.
        process = subprocess.Popen([*command, *argv], env={**os.environ, CHILD: "1", "TMPDIR": folder, "TEMP": folder, "TMP": folder})
        watch(process, plan)


def watch(process, plan):
    peak, started = 0, time.monotonic()
    try:
        while process.poll() is None:
            peak = max(peak, process_memory(process))
            if peak > plan["budget"]:
                process.kill()
                process.wait()
                raise Refused(
                    f"Blender arrêté à {peak / GB:.1f} Go : budget de {plan['budget'] / GB:.1f} Go dépassé. Rien n'a été écrit. Baisse --resolution.",
                    EXIT_MEMORY,
                )
            time.sleep(0.2)
    except KeyboardInterrupt:
        process.kill()
        raise
    if process.returncode:
        raise Refused(f"Blender s'est arrêté avec le code {process.returncode}. Son message est plus haut.", max(process.returncode, 1))
    print(f"✓ Terminé en {time.monotonic() - started:.0f} s, {peak / GB:.1f} Go au plus pour un budget de {plan['budget'] / GB:.1f} Go")


# --- Travail dans Blender -------------------------------------------------------------------------


def choose_device(bpy, wanted):
    """Première famille de GPU utilisable, sinon le processeur. Ne lève jamais d'erreur en mode auto."""
    scene = bpy.context.scene
    scene.cycles.device = "CPU"
    if wanted == "cpu":
        return "processeur"
    try:
        preferences = bpy.context.preferences.addons["cycles"].preferences
        for family in ("OPTIX", "CUDA", "HIP", "ONEAPI", "METAL"):
            try:
                preferences.compute_device_type = family
                preferences.refresh_devices()
            except (TypeError, RuntimeError):
                continue  # Famille absente de ce système.
            devices = [device for device in preferences.devices if device.type == family]
            if devices:
                for device in preferences.devices:
                    device.use = device.type == family
                scene.cycles.device = "GPU"
                return f"{devices[0].name} ({family})"
        preferences.compute_device_type = "NONE"
    except (KeyError, AttributeError, TypeError):
        pass
    if wanted == "gpu":
        raise Refused("Aucune carte graphique utilisable par Cycles. Relance avec --device auto.")
    return "processeur, faute de carte graphique utilisable"


def with_fallback(bpy, options, work):
    """Un pilote ancien ou une carte trop petite échoue en plein calcul : on recommence sur le processeur."""
    try:
        return work()
    except RuntimeError as error:
        if bpy.context.scene.cycles.device != "GPU" or options.device == "gpu":
            raise
        print(f"! La carte graphique a échoué ({str(error).strip()}). Nouvel essai sur le processeur.")
        bpy.context.scene.cycles.device = "CPU"
        return work()


def lod_level(item):
    """Niveau de détail d'un objet, porté par son nom ou celui d'un parent ; None s'il est toujours affiché."""
    while item:
        found = LOD_NAME.search(item.name)
        if found:
            return int(found[1])
        item = item.parent
    return None


def import_asset(bpy, path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(path))
    for item in list(bpy.data.objects):
        if item.type in ("LIGHT", "CAMERA"):  # Le moteur les ignore aussi.
            bpy.data.objects.remove(item)
    meshes = [item for item in bpy.context.scene.objects if item.type == "MESH"]
    for item in meshes:
        if item.data.users > 1:
            item.data = item.data.copy()  # Deux exemplaires ne reçoivent pas la même lumière.
    return meshes


def add_light_coordinates(bpy, meshes, resolution):
    """Déplie chaque maillage dans une image commune, sans toucher à ses coordonnées de texture."""
    channel = max(1, max(len(item.data.uv_layers) for item in meshes))
    if channel > 3:
        raise Refused("Le modèle a déjà quatre jeux de coordonnées UV : aucun n'est libre pour la lumière.")
    for item in meshes:
        layers = item.data.uv_layers
        while len(layers) < channel:
            layers.new(name=f"UVMap{len(layers)}")
        layers.active = layers.new(name="Lightmap")
        item.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    margin = 4 / resolution
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=margin, area_weight=0, correct_aspect=False, scale_to_bounds=False)
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.average_islands_scale()
    bpy.ops.uv.pack_islands(margin_method="FRACTION", margin=margin, rotate=True)
    bpy.ops.object.mode_set(mode="OBJECT")
    return channel


def bounds(bpy, meshes):
    from mathutils import Vector

    corners = [item.matrix_world @ Vector(corner) for item in meshes for corner in item.bound_box]
    return [min(corner[axis] for corner in corners) for axis in range(3)], [max(corner[axis] for corner in corners) for axis in range(3)]


def place_asset(bpy, meshes, heading):
    """Même repère que le moteur : centre de la base à l'origine, puis rotation du niveau."""
    lowest = min((level for level in map(lod_level, meshes) if level is not None), default=None)
    first = [item for item in meshes if lod_level(item) in (None, lowest)]
    low, high = bounds(bpy, first)
    pivot = bpy.data.objects.new("Pivot", None)
    bpy.context.scene.collection.objects.link(pivot)
    for item in list(bpy.context.scene.objects):
        if item.parent is None and item is not pivot:
            item.parent = pivot
    from mathutils import Matrix

    centered = Matrix.Translation((-(low[0] + high[0]) / 2, -(low[1] + high[1]) / 2, -low[2]))
    pivot.matrix_world = Matrix.Rotation(math.radians(heading), 4, "Z") @ centered
    bpy.context.view_layer.update()
    return math.dist(low, high) / 2


def add_light(bpy, light, radius, ground_color):
    """Soleil, ciel et sol du moteur. glTF a Y vers le haut, Blender Z : (x, y, z) devient (x, −z, y)."""
    import numpy
    from mathutils import Vector

    scene = bpy.context.scene
    sky = light["sky"]
    width, height = sky["width"], sky["height"]
    values = numpy.frombuffer(base64.b64decode(sky["data"]), dtype="<f2").astype(numpy.float32).reshape(height, width, 3)
    image = bpy.data.images.new("Ciel", width, height, float_buffer=True, is_data=True)
    image.pixels.foreach_set(numpy.dstack([values, numpy.ones((height, width), numpy.float32)]).ravel())
    image.update()

    world = bpy.data.worlds.new("Ciel")
    scene.world = world
    world.use_nodes = True
    nodes, links = world.node_tree.nodes, world.node_tree.links
    background = next(node for node in nodes if node.type == "BACKGROUND")
    texture = nodes.new("ShaderNodeTexEnvironment")
    texture.image = image
    links.new(texture.outputs["Color"], background.inputs["Color"])

    sun = None
    if light.get("sun"):
        x, y, z = light["sun"]["direction"]
        lamp = bpy.data.lights.new("Soleil", "SUN")
        lamp.color = light["sun"]["color"]
        lamp.energy = light["sun"]["intensity"]
        lamp.angle = math.radians(1)
        sun = bpy.data.objects.new("Soleil", lamp)
        sun.rotation_mode = "QUATERNION"
        sun.rotation_quaternion = Vector((x, -z, y)).to_track_quat("Z", "Y")
        scene.collection.objects.link(sun)

    material = bpy.data.materials.new("Sol")
    material.use_nodes = True
    shader = next(node for node in material.node_tree.nodes if node.type == "BSDF_PRINCIPLED")
    shader.inputs["Base Color"].default_value = (*ground_color, 1)
    shader.inputs["Roughness"].default_value = 1
    plane = bpy.data.meshes.new("Sol")
    corners = 64
    plane.from_pydata(
        [(60 * radius * math.cos(k * math.tau / corners), 60 * radius * math.sin(k * math.tau / corners), 0) for k in range(corners)],
        [],
        [range(corners)],
    )
    plane.materials.append(material)
    scene.collection.objects.link(bpy.data.objects.new("Sol", plane))
    return background, sun


def prepare_cycles(bpy, options):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    cycles = scene.cycles
    cycles.samples = options.samples
    cycles.use_adaptive_sampling = False
    cycles.use_auto_tile = True
    cycles.tile_size = 256
    cycles.max_bounces = 6
    cycles.caustics_reflective = cycles.caustics_refractive = False
    cycles.sample_clamp_indirect = 10
    cycles.seed = 0  # Deux bakes identiques donnent la même image.
    scene.render.use_persistent_data = False
    device = choose_device(bpy, options.device)
    print(f"  Calcul       {device}")


def bake_pass(bpy, options, meshes, image, passes):
    """Une passe de lumière reçue, sans la couleur des matières. Chaque niveau de détail est calculé seul."""
    import numpy

    levels = sorted({level for level in map(lod_level, meshes) if level is not None}) or [None]
    image.pixels.foreach_set(numpy.zeros(len(image.pixels), numpy.float32))
    for index, level in enumerate(levels):
        targets = []
        for item in meshes:
            own = lod_level(item)
            item.hide_render = own not in (None, level)
            is_target = own == level or (own is None and index == 0)
            item.select_set(is_target)
            if is_target:
                targets.append(item)
        if not targets:
            continue
        bpy.context.view_layer.objects.active = targets[0]
        with_fallback(
            bpy,
            options,
            lambda: bpy.ops.object.bake(type="DIFFUSE", pass_filter=passes, use_clear=False, margin=4, margin_type="EXTEND", uv_layer="Lightmap"),
        )
    pixels = numpy.empty(len(image.pixels), numpy.float32)
    image.pixels.foreach_get(pixels)
    return pixels.reshape(options.resolution, options.resolution, 4)


def denoise(bpy, pixels, folder):
    """
    Débruite une image avec OpenImageDenoise : un bake ne le fait pas lui-même. On photographie l'image sur un
    écran lumineux, en laissant Cycles débruiter le rendu. Le compositeur, lui, plante sans carte graphique.
    """
    import numpy

    height, width = pixels.shape[:2]
    source = bpy.data.images.new("Bruit", width, height, float_buffer=True, is_data=True)
    source.pixels.foreach_set(numpy.ascontiguousarray(pixels, numpy.float32).ravel())
    source.update()
    scene = bpy.data.scenes.new("Débruitage")
    try:
        material = bpy.data.materials.new("Écran")
        material.use_nodes = True
        tree = material.node_tree
        tree.nodes.clear()
        reader, light, output = (tree.nodes.new(f"ShaderNode{name}") for name in ("TexImage", "Emission", "OutputMaterial"))
        reader.image, reader.interpolation = source, "Closest"
        tree.links.new(reader.outputs["Color"], light.inputs["Color"])
        tree.links.new(light.outputs[0], output.inputs["Surface"])
        screen = bpy.data.meshes.new("Écran")
        screen.from_pydata([(-0.5, -0.5, 0), (0.5, -0.5, 0), (0.5, 0.5, 0), (-0.5, 0.5, 0)], [], [(0, 1, 2, 3)])
        for corner, at in zip(screen.uv_layers.new().data, ((0, 0), (1, 0), (1, 1), (0, 1))):
            corner.uv = at
        screen.materials.append(material)
        scene.collection.objects.link(bpy.data.objects.new("Écran", screen))
        lens = bpy.data.cameras.new("Écran")
        lens.type, lens.ortho_scale = "ORTHO", 1
        scene.camera = bpy.data.objects.new("Œil", lens)
        scene.camera.location.z = 1
        scene.collection.objects.link(scene.camera)

        scene.render.engine = "CYCLES"
        scene.render.resolution_x, scene.render.resolution_y = width, height
        scene.render.resolution_percentage = 100
        scene.render.use_compositing = False
        scene.cycles.device = "CPU"
        scene.cycles.samples = 1
        scene.cycles.filter_width = 0.01  # Un pixel de l'écran, un pixel de l'image.
        scene.cycles.use_denoising = True
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
        scene.cycles.denoising_input_passes = "RGB"
        settings = scene.render.image_settings
        settings.file_format, settings.color_depth = "OPEN_EXR", "32"
        scene.render.filepath = str(Path(folder) / "net.exr")
        bpy.ops.render.render(write_still=True, scene=scene.name)
        result = bpy.data.images.load(scene.render.filepath)
        result.colorspace_settings.name = "Non-Color"
        clean = numpy.empty(len(result.pixels), numpy.float32)
        result.pixels.foreach_get(clean)
        clean = clean.reshape(height, width, -1)[..., :3]
        # Un écran mal photographié fausserait toute la lumière : la moyenne doit rester la même.
        before, after = float(pixels[..., :3].mean()), float(clean.mean())
        if not numpy.isfinite(clean).all() or abs(after - before) > before * 0.05:
            raise RuntimeError(f"luminosité modifiée, {before:.3f} puis {after:.3f}")
        return clean
    except (RuntimeError, AttributeError, KeyError, TypeError, ValueError) as error:
        print(f"! Débruitage impossible ({str(error).strip()}) : la lightmap garde un peu de grain.")
        return pixels[..., :3]
    finally:
        bpy.data.scenes.remove(scene)


def encode(light, covered):
    """Lumière sans borne vers huit bits : valeur maximale mise à part, puis courbe sRGB, lue par le GPU."""
    import numpy

    peak = float(numpy.percentile(light[covered].max(axis=1), 99.9)) if covered.any() else 0
    if peak <= 1e-6:
        raise Refused("Le bake est entièrement noir : le décor est-il fermé, ou sans matière diffuse ?", 1)
    scaled = numpy.clip(light / peak, 0, 1)
    # Zones vides à la teinte moyenne : pas de liseré noir, et une image plus légère.
    scaled[~covered] = scaled[covered].mean(axis=0)
    return numpy.where(scaled <= 0.0031308, scaled * 12.92, 1.055 * numpy.power(scaled, 1 / 2.4) - 0.055), peak


def bake(bpy, options, plan):
    import numpy

    stem = options.asset.stem
    folder = options.out or options.asset.parent
    meshes = import_asset(bpy, options.asset)
    channel = add_light_coordinates(bpy, meshes, options.resolution)

    with tempfile.TemporaryDirectory(prefix="bake-") as temporary:
        # Rien n'arrive dans le projet avant la réussite de tout le calcul.
        model = Path(temporary) / f"{stem}.baked.glb"
        bpy.ops.export_scene.gltf(filepath=str(model), export_format="GLB", export_animations=True, export_yup=True)

        light = plan["light"]
        radius = place_asset(bpy, meshes, options.heading)
        background, sun = add_light(bpy, light, radius, light["ground"])
        prepare_cycles(bpy, options)

        size = options.resolution
        image = bpy.data.images.new("Lightmap", size, size, alpha=True, float_buffer=True, is_data=True)
        for item in meshes:
            if not item.data.materials:
                item.data.materials.append(bpy.data.materials.new("Matière"))
            for material in filter(None, item.data.materials):
                material.use_nodes = True
                node = material.node_tree.nodes.new("ShaderNodeTexImage")
                node.image = image
                material.node_tree.nodes.active = node

        # Le moteur garde le soleil direct et ses ombres en temps réel : on ne calcule que le reste.
        if sun:
            sun.hide_render = True
        total = bake_pass(bpy, options, meshes, image, {"DIRECT", "INDIRECT"})
        covered = total[..., 3] > 0
        if sun:
            sun.hide_render = False
            background.inputs["Strength"].default_value = 0
            total[..., :3] += bake_pass(bpy, options, meshes, image, {"INDIRECT"})[..., :3]
        covered |= total[..., :3].max(axis=2) > 0
        clean = numpy.maximum(denoise(bpy, total, temporary), 0)
        encoded, peak = encode(clean, covered)

        name = f"{stem}.lightmap.{options.format}"
        result = bpy.data.images.new("Résultat", size, size, is_data=True)
        result.pixels.foreach_set(numpy.dstack([encoded, numpy.ones((size, size))]).astype(numpy.float32).ravel())
        result.file_format = options.format.upper()
        result.save(filepath=str(Path(temporary) / name), quality=92)
        manifest = {
            "version": 1,
            "model": model.name,
            "map": name,
            "channel": channel,
            "range": round(peak, 5),
            "light": plan["light_name"],
            "heading": options.heading,
        }
        (Path(temporary) / f"{stem}.lightmap.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        folder.mkdir(parents=True, exist_ok=True)
        for file in (model.name, name, f"{stem}.lightmap.json"):
            shutil.copyfile(Path(temporary) / file, folder / file)
            print(f"  → {folder / file} ({(folder / file).stat().st_size / 1024:.0f} Ko)")


def render_reference(bpy, options, plan):
    """Même image que la Chambre Noire, calculée par Cycles : même caméra, même lumière, mêmes couleurs."""
    from mathutils import Matrix, Vector

    view = json.loads(options.camera.read_text(encoding="utf-8"))
    meshes = import_asset(bpy, options.asset)
    lowest = min((level for level in map(lod_level, meshes) if level is not None), default=None)
    for item in meshes:
        item.hide_render = lod_level(item) not in (None, lowest)
    radius = place_asset(bpy, meshes, options.heading)
    background, _ = add_light(bpy, plan["light"], radius, view["floor"])
    prepare_cycles(bpy, options)
    scene = bpy.context.scene
    scene.cycles.use_denoising = True
    try:
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
    except TypeError:
        print("! OpenImageDenoise indisponible : l'image garde un peu de grain.")

    # Fond uni vu par la caméra, vrai ciel pour tout le reste.
    tree = background.id_data
    flat, mix, rays = tree.nodes.new("ShaderNodeBackground"), tree.nodes.new("ShaderNodeMixShader"), tree.nodes.new("ShaderNodeLightPath")
    flat.inputs["Color"].default_value = (*view["background"], 1)
    tree.links.new(rays.outputs["Is Camera Ray"], mix.inputs[0])
    tree.links.new(background.outputs[0], mix.inputs[1])
    tree.links.new(flat.outputs[0], mix.inputs[2])
    tree.links.new(mix.outputs[0], next(node for node in tree.nodes if node.type == "OUTPUT_WORLD").inputs[0])

    to_blender = lambda point: Vector((point[0], -point[2], point[1]))
    lens = bpy.data.cameras.new("Caméra")
    lens.sensor_fit, lens.angle = "VERTICAL", math.radians(view["fov"])
    lens.clip_start, lens.clip_end = view["near"], view["far"]
    camera = bpy.data.objects.new("Caméra", lens)
    position = to_blender(view["position"])
    camera.matrix_world = Matrix.Translation(position) @ (to_blender(view["target"]) - position).to_track_quat("-Z", "Y").to_matrix().to_4x4()
    scene.collection.objects.link(camera)
    scene.camera = camera
    scene.render.resolution_x, scene.render.resolution_y = view["size"]
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.dither_intensity = 0
    scene.view_settings.view_transform = "Khronos PBR Neutral"
    options.reference.parent.mkdir(parents=True, exist_ok=True)
    scene.render.filepath = str(options.reference.resolve())
    with_fallback(bpy, options, lambda: bpy.ops.render.render(write_still=True))
    print(f"  → {options.reference}")


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace", line_buffering=True)
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else sys.argv[1:]
    options = parse_options(argv)
    is_child = CHILD in os.environ
    plan = make_plan(options)
    if not is_child:
        print_plan(options, plan)
    if is_child or "bpy" in sys.modules:
        if options.dry_run:
            print("✓ Réglages valides. Rien n'a été calculé (--dry-run).")
            return
        import bpy

        warnings.simplefilter("ignore", DeprecationWarning)  # `use_nodes` reste nécessaire avant Blender 5.
        (render_reference if options.reference else bake)(bpy, options, plan)
        return
    blender = find_blender(options.blender)
    if options.dry_run:
        print(f"  Blender      {blender[0] if blender else 'absent : à installer avant de lancer le calcul'}")
        print("✓ Réglages valides. Rien n'a été calculé (--dry-run).")
        return
    if not blender:
        raise Refused(NO_BLENDER, EXIT_NO_BLENDER)
    print(f"  Blender      {blender[0]}")
    launch(blender[1], argv, plan)


if __name__ == "__main__":
    try:
        main()
    except Refused as error:
        print(f"✗ {error}", file=sys.stderr)
        sys.stderr.flush()
        # Dans Blender, `sys.exit` ne fixe pas toujours le code de sortie du processus.
        if CHILD in os.environ or "bpy" in sys.modules:
            os._exit(error.code)
        sys.exit(error.code)
