"""Travail de import_blender_library.py à l'intérieur de Blender : inventaire d'un .blend, conversion d'un asset."""

import json
import math
import traceback
from pathlib import Path
from types import SimpleNamespace

from blender_process import Refused, choose_device, with_fallback

GEOMETRY = {"MESH", "CURVE", "SURFACE", "FONT", "META"}
EFFECTS = {
    "VOLUME": "volume (fumée, feu, VDB)",
    "FLUID": "simulation de fluide",
    "PARTICLES": "particules",
    "CURVES": "cheveux ou poils",
    "POINTCLOUD": "nuage de points",
    "GREASEPENCIL": "dessin Grease Pencil",
}
#: Au-delà, réaliser toutes les copies d'un asset remplirait la mémoire.
MAX_SOURCE_TRIANGLES = 3_000_000
#: Sous ce nombre de triangles, un niveau de détail ne fait rien gagner.
MIN_LOD_TRIANGLES = 1500
LOD_RATIOS = (0.35, 0.1)
PROCEDURAL = {"TEX_NOISE", "TEX_VORONOI", "TEX_WAVE", "TEX_MAGIC", "TEX_GRADIENT", "TEX_CHECKER", "TEX_BRICK", "TEX_GABOR"}
SOURCE_UV = "import_uv"


def run_job(bpy, path):
    """Lit une commande écrite par import_blender_library.py, et note chaque étape au fur et à mesure."""
    job = json.loads(Path(path).read_text(encoding="utf-8"))
    with open(job["events"], "a", encoding="utf-8") as events:

        def tell(**event):
            events.write(json.dumps(event, ensure_ascii=False) + "\n")
            events.flush()

        if "asset" in job:
            try:
                tell(result=convert(bpy, job))
            except Exception as error:  # Noté pour le rapport ; la trace complète reste dans le journal.
                traceback.print_exc()
                tell(error=" ".join(str(error).split()) or type(error).__name__)
        else:
            for file in job["files"]:
                try:
                    scan_file(bpy, job, file, tell)
                except Exception as error:  # Fichier abîmé ou trop récent : les autres restent lisibles.
                    traceback.print_exc()
                    tell(done={"file": file, "marked": 0, "others": 0, "meshes": 0, "scale": 1, "error": " ".join(str(error).split())})


# --- Inventaire -----------------------------------------------------------------------------------


def read_assets(bpy, path, names=None):
    """Assets marqués d'un fichier, copiés dans la session. `names` : {type: [noms]} pour n'en prendre qu'une partie."""
    kinds = ("objects", "collections", "node_groups")
    with bpy.data.libraries.load(str(path), link=False, assets_only=names is None) as (source, target):
        for kind in kinds:
            wanted = getattr(source, kind) if names is None else [name for name in getattr(source, kind) if name in names.get(kind, ())]
            setattr(target, kind, list(wanted))
        others = 0 if names else sum(len(getattr(source, kind)) for kind in ("materials", "worlds", "actions", "brushes", "scenes"))
    return [(kind, item) for kind in kinds for item in getattr(target, kind) if item], others


def read_scene(bpy, path):
    """Première scène d'un fichier : son échelle, et ce qu'elle montre."""
    with bpy.data.libraries.load(str(path), link=False) as (source, target):
        target.scenes = source.scenes[:1]
    return target.scenes[0] if target.scenes else None


def scan_file(bpy, job, file, tell):
    path = Path(job["input"]) / file
    tell(at=[file, None])
    bpy.ops.wm.read_factory_settings(use_empty=True)
    assets, others = read_assets(bpy, path)
    scene = read_scene(bpy, path)
    scale = scene.unit_settings.scale_length if scene else 1
    for kind, item in assets:
        if [file, item.name] in job["skip"]:
            continue
        tell(at=[file, item.name])
        data = item.asset_data
        found = {
            "file": file,
            "kind": kind,
            "name": item.name,
            "catalog": data.catalog_id,
            "tags": [tag.name for tag in data.tags],
            "license": data.license.strip(),
            "scale": scale,
        }
        try:
            found.update(look_at(bpy, kind, item))
        except Exception as error:  # Un asset illisible n'arrête pas l'inventaire.
            found.update(problem="error", message=str(error).strip())
        tell(asset=found)
    meshes = sum(item.type in GEOMETRY and not item.hide_render for item in scene.objects) if scene else 0
    tell(done={"file": file, "marked": len(assets), "others": others, "meshes": meshes, "scale": scale})


def show_asset(bpy, kind, item):
    """Place un asset seul dans la scène. Retourne de quoi l'en retirer."""
    scene = bpy.context.scene
    shelf = bpy.data.collections.new("Import")
    scene.collection.children.link(shelf)
    if kind == "collections":
        shelf.children.link(item)
        root = None
    elif kind == "scenes":
        root = None
        for owner in [*item.collection.children]:
            shelf.children.link(owner)
        for owner in item.collection.objects:
            shelf.objects.link(owner)
    else:
        root = item
        if kind == "node_groups":
            root = bpy.data.objects.new(item.name, bpy.data.meshes.new(item.name))
            root.modifiers.new(item.name, "NODES").node_group = item
        root.hide_viewport = root.hide_render = False
        shelf.objects.link(root)
    bpy.context.view_layer.update()
    return shelf, root


def is_only_volume(material):
    """Une boîte de brouillard : la matière n'a qu'un volume, aucune surface à dessiner."""
    if not material or not material.node_tree:
        return False
    output = material.node_tree.get_output_node("CYCLES") or material.node_tree.get_output_node("ALL")
    return bool(output) and output.inputs["Volume"].is_linked and not output.inputs["Surface"].is_linked


def visible_parts(bpy, effects):
    """
    Tout ce que montre la scène, modificateurs, Geometry Nodes et instances compris : (objet évalué, place, hasard).
    Ce qui n'a pas de surface est noté dans `effects`.
    """
    graph = bpy.context.evaluated_depsgraph_get()
    for copy in graph.object_instances:
        item = copy.object
        source = item.original
        if not copy.show_self or source.hide_render:
            continue
        if item.type in EFFECTS:
            effects.add(EFFECTS[item.type])
            continue
        if item.type not in GEOMETRY:
            continue
        modifiers = [] if copy.is_instance else source.modifiers
        if any(entry.type == "FLUID" and entry.fluid_type == "DOMAIN" for entry in modifiers):
            effects.add(EFFECTS["FLUID"])
            continue
        systems = [entry.particle_system.settings for entry in modifiers if entry.type == "PARTICLE_SYSTEM"]
        loose = [settings for settings in systems if settings.render_type not in ("OBJECT", "COLLECTION")]
        if loose:
            effects.add(EFFECTS["PARTICLES" if any(settings.type == "EMITTER" for settings in loose) else "CURVES"])
            if any(settings.type == "EMITTER" for settings in loose):
                continue  # Un émetteur d'étincelles n'est pas un décor. Un rocher moussu, si.
        materials = [slot.material for slot in item.material_slots]
        if materials and all(map(is_only_volume, materials)):
            effects.add(EFFECTS["VOLUME"])
            continue
        yield item, copy.matrix_world.copy(), copy.random_id / 2**32


def count_triangles(item):
    if item.type == "MESH":
        return len(item.data.loop_triangles) or sum(len(face.vertices) - 2 for face in item.data.polygons)
    mesh = item.to_mesh()
    total = sum(len(face.vertices) - 2 for face in mesh.polygons) if mesh else 0
    item.to_mesh_clear()
    return total


def look_at(bpy, kind, item):
    """Un asset est-il exportable en maillage ? Triangles d'origine, ou raison de l'exclure."""
    if kind == "node_groups" and (item.bl_idname != "GeometryNodeTree" or not item.is_modifier):
        return {"problem": "not-a-model", "message": "groupe de nœuds : ce n'est pas un modèle 3D."}
    shelf, root = show_asset(bpy, kind, item)
    try:
        effects, triangles = set(), 0
        for part, _, _ in visible_parts(bpy, effects):
            triangles += count_triangles(part)
    finally:
        bpy.data.collections.remove(shelf)
        if kind == "node_groups":
            bpy.data.objects.remove(root)
    named = ", ".join(sorted(effects))
    if triangles > MAX_SOURCE_TRIANGLES:
        return {"problem": "too-heavy", "message": f"{triangles} triangles à réaliser, {MAX_SOURCE_TRIANGLES} au plus.", "triangles": triangles}
    if triangles == 0 and effects:
        return {"problem": "effect", "message": f"{named} : non exportable en maillage."}
    if triangles == 0:
        reason = "groupe de nœuds qui attend un maillage à modifier" if kind == "node_groups" else "aucune surface visible"
        return {"problem": "no-mesh", "message": f"{reason}."}
    return {"triangles": triangles, "warnings": [f"Partie ignorée, non exportable en maillage : {named}."] if effects else []}


# --- Maillage -------------------------------------------------------------------------------------


def add_attribute(numpy, mesh, name, kind, values):
    layer = mesh.attributes.new(name, kind, "POINT")
    layer.data.foreach_set("vector" if kind == "FLOAT_VECTOR" else "value", numpy.ascontiguousarray(values, numpy.float32).ravel())


def remember_coordinates(numpy, mesh, matrix, chance):
    """
    Une matière procédurale se place d'après l'objet qui la porte. Avant de fondre toutes les pièces en une seule,
    chacune garde donc ses coordonnées d'origine dans des attributs, que `use_remembered` fait relire aux matières.
    """
    count = len(mesh.vertices)
    points = numpy.empty(count * 3, numpy.float32)
    mesh.vertices.foreach_get("co", points)
    points = points.reshape(-1, 3)
    low, size = points.min(axis=0), numpy.ptp(points, axis=0)
    add_attribute(numpy, mesh, "import_object", "FLOAT_VECTOR", points)
    add_attribute(numpy, mesh, "import_generated", "FLOAT_VECTOR", (points - low) / numpy.where(size > 1e-9, size, 1))
    add_attribute(numpy, mesh, "import_location", "FLOAT_VECTOR", numpy.tile(numpy.array(matrix.translation), (count, 1)))
    add_attribute(numpy, mesh, "import_random", "FLOAT", numpy.full(count, chance))
    uvs = numpy.zeros(len(mesh.loops) * 2, numpy.float32)
    layer = next((entry for entry in mesh.uv_layers if entry.active_render), None)
    if layer:
        layer.data.foreach_get("uv", uvs)
    while len(mesh.uv_layers) > 6:  # Huit jeux au plus : il en faut un pour la source et un pour l'atlas.
        mesh.uv_layers.remove(mesh.uv_layers[-1])
    mesh.uv_layers.new(name=SOURCE_UV).data.foreach_set("uv", uvs)


def realize(bpy, job):
    """Applique modificateurs, Geometry Nodes et instances, et fond le tout en un seul maillage en mètres."""
    import numpy
    from mathutils import Matrix

    path, asset = Path(job["input"]) / job["asset"]["file"], job["asset"]
    if asset["kind"] == "scenes":
        kind, item = "scenes", read_scene(bpy, path)
    else:
        found, _ = read_assets(bpy, path, {asset["kind"]: [asset["name"]]})
        kind, item = found[0]
    show_asset(bpy, kind, item)

    graph = bpy.context.evaluated_depsgraph_get()
    meshes = {}
    parts = []
    # Liste d'abord : créer des maillages pendant le parcours l'invaliderait.
    for part, matrix, chance in visible_parts(bpy, set()):
        key = (part.original.name, part.data.as_pointer() if part.data else 0)
        if key not in meshes:
            meshes[key] = bpy.data.meshes.new_from_object(part, preserve_all_data_layers=True, depsgraph=graph)
        if meshes[key] and len(meshes[key].polygons):
            parts.append((meshes[key], matrix, chance))
    if not parts:
        raise Refused("Aucune surface visible.")

    blank = None
    joined = []
    for mesh, matrix, chance in parts:
        mesh = mesh.copy()
        if not any(mesh.materials):
            blank = blank or bpy.data.materials.new("Matière")
            mesh.materials.clear()
            mesh.materials.append(blank)
        remember_coordinates(numpy, mesh, matrix, chance)
        placed = Matrix.Scale(asset["scale"], 4) @ matrix
        mesh.transform(placed)
        if placed.determinant() < 0:
            mesh.flip_normals()
        joined.append(bpy.data.objects.new("Pièce", mesh))

    clear_scene(bpy)
    scene = bpy.context.scene
    for item in joined:
        scene.collection.objects.link(item)
        item.select_set(True)
    bpy.context.view_layer.objects.active = joined[0]
    if len(joined) > 1:
        bpy.ops.object.join()
    model = joined[0]
    model.name = "Modèle"
    points = numpy.empty(len(model.data.vertices) * 3, numpy.float32)
    model.data.vertices.foreach_get("co", points)
    points = points.reshape(-1, 3)
    if not numpy.isfinite(points).all():
        raise Refused("La géométrie contient des coordonnées invalides.")
    # Centre de la base à l'origine, comme dans le moteur. Les coordonnées de matière, elles, sont déjà mémorisées.
    low, high = points.min(axis=0), points.max(axis=0)
    model.data.transform(Matrix.Translation((-(low[0] + high[0]) / 2, -(low[1] + high[1]) / 2, -low[2])))
    return model


def clear_scene(bpy):
    scene = bpy.context.scene
    for child in list(scene.collection.children):
        scene.collection.children.unlink(child)
    for item in list(scene.collection.objects):
        scene.collection.objects.unlink(item)


def triangles_of(item):
    return sum(len(face.vertices) - 2 for face in item.data.polygons)


def simplify(bpy, source, name, target):
    """Copie en triangles, ramenée à `target` triangles si elle en a plus."""
    copy = source.copy()
    copy.data = source.data.copy()
    copy.name = copy.data.name = name
    bpy.context.scene.collection.objects.link(copy)
    total = triangles_of(copy)
    if total > target:
        if "custom_normal" in copy.data.attributes:  # Ces normales ne valent que pour les sommets d'origine.
            copy.data.attributes.remove(copy.data.attributes["custom_normal"])
        reducer = copy.modifiers.new("Budget", "DECIMATE")
        reducer.ratio = target / total
    copy.modifiers.new("Triangles", "TRIANGULATE")
    graph = bpy.context.evaluated_depsgraph_get()
    result = bpy.data.meshes.new_from_object(copy.evaluated_get(graph), preserve_all_data_layers=True, depsgraph=graph)
    copy.modifiers.clear()
    copy.data = result
    return copy


def unwrap(bpy, item, size):
    """Déplie tout le modèle dans une seule image."""
    layers = item.data.uv_layers
    layers.active = layers.new(name="Atlas")
    layers["Atlas"].active_render = True
    for other in bpy.context.scene.objects:
        other.select_set(other == item)
    bpy.context.view_layer.objects.active = item
    margin = 2 / size
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=margin, area_weight=0, correct_aspect=False, scale_to_bounds=False)
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.average_islands_scale()
    bpy.ops.uv.pack_islands(margin_method="FRACTION", margin=margin, rotate=True, shape_method="AABB")  # Exact, il cherche une minute pour un cube.
    bpy.ops.object.mode_set(mode="OBJECT")


# --- Matières -------------------------------------------------------------------------------------


def use_remembered(bpy, materials):
    """Fait lire aux matières les coordonnées mémorisées par `remember_coordinates`."""
    trees = [material.node_tree for material in materials if material.node_tree]
    trees += [group for group in bpy.data.node_groups if group.bl_idname == "ShaderNodeTree"]
    for tree in trees:

        def attribute(name, output="Vector"):
            node = tree.nodes.new("ShaderNodeAttribute")
            node.attribute_name = name
            return node.outputs[output]

        def uv():
            node = tree.nodes.new("ShaderNodeUVMap")
            node.uv_map = SOURCE_UV
            return node.outputs[0]

        def redirect(socket, make):
            targets = [link.to_socket for link in socket.links]
            source = make() if targets else None
            for target in targets:
                tree.links.new(source, target)

        for node in list(tree.nodes):
            if node.type == "TEX_COORD":
                redirect(node.outputs["UV"], uv)
                redirect(node.outputs["Generated"], lambda: attribute("import_generated"))
                if not node.object:
                    redirect(node.outputs["Object"], lambda: attribute("import_object"))
            elif node.type == "OBJECT_INFO":
                redirect(node.outputs["Random"], lambda: attribute("import_random", "Fac"))
                redirect(node.outputs["Location"], lambda: attribute("import_location"))
            elif node.type in ("UVMAP", "NORMAL_MAP", "TANGENT") and not node.uv_map:
                node.uv_map = SOURCE_UV
            elif node.type == "TEX_IMAGE" and not node.inputs["Vector"].is_linked:
                tree.links.new(uv(), node.inputs["Vector"])
            elif node.type in PROCEDURAL and "Vector" in node.inputs and not node.inputs["Vector"].is_linked:
                tree.links.new(attribute("import_generated"), node.inputs["Vector"])


class Channels:
    """
    Isole un canal PBR d'une matière (couleur, rugosité…) en remontant ses nœuds jusqu'aux surfaces.
    Un résultat est un triplet constant, une prise à relier, ou None quand la branche n'a pas ce canal.
    """

    NAMES = ("base", "roughness", "metallic", "emission", "alpha")
    EMPTY = {"base": (0.8,) * 3, "roughness": (0.8,) * 3, "metallic": (0,) * 3, "emission": (0,) * 3, "alpha": (1,) * 3}
    GLASS_ALPHA = 0.15  # Le moteur ne réfracte pas : un verre devient un vernis à demi transparent.

    def __init__(self, warn):
        self.warn = warn
        self.exposed = {}

    def of(self, tree, socket, name):
        """Canal `name` de la surface branchée sur `socket`."""
        if not socket.is_linked:
            return None
        link = socket.links[0]
        node, output = link.from_node, link.from_socket
        if node.mute:
            through = next((entry.from_socket for entry in node.internal_links if entry.to_socket == output), None)
            return self.of(tree, through, name) if through else None
        read = getattr(self, f"read_{node.type.lower()}", self.read_surface)
        return read(tree, node, output, name)

    def value(self, socket):
        """Valeur d'une prise ordinaire : ce qui y est branché, sinon son réglage."""
        if socket.is_linked:
            return socket.links[0].from_socket
        value = socket.default_value
        return tuple(value)[:3] if hasattr(value, "__len__") else (float(value),) * 3

    def combine(self, tree, blend, factor, a, b):
        if factor in ((0,) * 3, (1,) * 3) and blend == "MIX":
            return b if factor[0] else a
        if a == b and blend == "MIX":
            return a
        node = tree.nodes.new("ShaderNodeMix")
        node.data_type, node.blend_type, node.clamp_factor = "RGBA", blend, True
        slots = [socket for socket in node.inputs if socket.enabled]
        for socket, value in zip(slots, (factor, a, b)):
            if not isinstance(value, tuple):
                tree.links.new(value, socket)
            else:
                socket.default_value = value[0] if socket.type == "VALUE" else (*value, 1)
        return next(socket for socket in node.outputs if socket.enabled)

    def read_reroute(self, tree, node, output, name):
        return self.of(tree, node.inputs[0], name)

    def read_mix_shader(self, tree, node, output, name):
        a, b = (self.of(tree, socket, name) for socket in (node.inputs[1], node.inputs[2]))
        if name == "alpha":
            a, b = ((1,) * 3 if side is None else side for side in (a, b))
        elif name == "emission":
            a, b = ((0,) * 3 if side is None else side for side in (a, b))
        elif a is None or b is None:
            return b if a is None else a
        return self.combine(tree, "MIX", self.value(node.inputs[0]), a, b)

    def read_add_shader(self, tree, node, output, name):
        a, b = (self.of(tree, socket, name) for socket in node.inputs[:2])
        if a is None or b is None:
            return b if a is None else a
        return self.combine(tree, "ADD", (1,) * 3, a, b) if name == "emission" else a

    def read_group(self, tree, node, output, name):
        inner = node.node_tree
        if not inner:
            return None
        key = (inner, output.identifier, name)
        if key not in self.exposed:
            end = next((entry for entry in inner.nodes if entry.type == "GROUP_OUTPUT" and entry.is_active_output), None)
            source = next((entry for entry in end.inputs if entry.identifier == output.identifier), None) if end else None
            found = self.of(inner, source, name) if source else None
            if found is not None and not isinstance(found, tuple):
                exit_socket = inner.interface.new_socket(f"import {name}", in_out="OUTPUT", socket_type="NodeSocketColor")
                inner.links.new(found, next(entry for entry in end.inputs if entry.identifier == exit_socket.identifier))
                found = exit_socket.identifier
            self.exposed[key] = found
        found = self.exposed[key]
        return next(entry for entry in node.outputs if entry.identifier == found) if isinstance(found, str) else found

    def read_group_input(self, tree, node, output, name):
        self.warn("Une matière reçoit une surface à travers un groupe de nœuds : cette partie est simplifiée.")
        return None

    def read_bsdf_transparent(self, tree, node, output, name):
        return (0,) * 3 if name == "alpha" else None

    read_holdout = read_bsdf_transparent

    def read_emission(self, tree, node, output, name):
        if name != "emission":
            return (0,) * 3 if name == "base" else None
        return self.scaled(tree, self.value(node.inputs["Color"]), self.value(node.inputs["Strength"]))

    def scaled(self, tree, color, strength):
        if isinstance(color, tuple) and isinstance(strength, tuple):
            return tuple(value * strength[0] for value in color)
        if (0,) * 3 in (color, strength):
            return (0,) * 3
        node = tree.nodes.new("ShaderNodeVectorMath")
        node.operation = "MULTIPLY"
        for socket, value in zip(node.inputs, (color, strength)):
            if isinstance(value, tuple):
                socket.default_value = value
            else:
                tree.links.new(value, socket)
        return node.outputs[0]

    def read_bsdf_principled(self, tree, node, output, name):
        if name == "emission":
            return self.scaled(tree, self.value(node.inputs["Emission Color"]), self.value(node.inputs["Emission Strength"]))
        if name == "alpha":
            glass = node.inputs["Transmission Weight"]
            if glass.is_linked or glass.default_value > 0.5:
                self.warn("Verre rendu à demi transparent, sans réfraction.")
                return (self.GLASS_ALPHA,) * 3
            return self.value(node.inputs["Alpha"])
        return self.value(node.inputs[{"base": "Base Color", "roughness": "Roughness", "metallic": "Metallic"}[name]])

    def read_surface(self, tree, node, output, name):
        """Toute autre surface : diffuse, brillante, verre… d'après les réglages qu'elle propose."""
        if name == "emission":
            return None
        if name == "alpha":
            if node.type not in ("BSDF_GLASS", "BSDF_REFRACTION"):
                return None
            self.warn("Verre rendu à demi transparent, sans réfraction.")
            return (self.GLASS_ALPHA,) * 3
        if name == "metallic":
            return (float(node.type in ("BSDF_GLOSSY", "BSDF_METALLIC")),) * 3
        socket = next((node.inputs[key] for key in (("Base Color", "Color") if name == "base" else ("Roughness",)) if key in node.inputs), None)
        if socket is None:
            if name == "base":
                self.warn(f"Surface « {node.bl_label} » non gérée : couleur grise à la place.")
            return None
        # La rugosité d'une surface diffuse ne parle pas de reflets.
        return (1,) * 3 if name == "roughness" and node.type == "BSDF_DIFFUSE" else self.value(socket)


def prepare_materials(bpy, materials, warn):
    """Pour chaque matière : de quoi n'en montrer qu'un canal, et son type de transparence."""
    use_remembered(bpy, materials)
    channels = Channels(warn)
    prepared = {}
    for material in materials:
        if not material.node_tree:
            material.use_nodes = True
        tree = material.node_tree
        output = tree.get_output_node("CYCLES") or tree.get_output_node("ALL") or tree.nodes.new("ShaderNodeOutputMaterial")
        found = {}
        for name in Channels.NAMES:
            value = channels.of(tree, output.inputs["Surface"], name)
            found[name] = Channels.EMPTY[name] if value is None else value
        alpha = found["alpha"]
        # Des feuilles découpées par une image se trient mal si elles sont à demi transparentes : découpe franche.
        clear = "OPAQUE" if alpha == (1,) * 3 else "BLEND" if isinstance(alpha, tuple) else "MASK"
        surface = output.inputs["Surface"].links[0].from_socket if output.inputs["Surface"].is_linked else None
        light = tree.nodes.new("ShaderNodeEmission")
        prepared[material] = {"tree": tree, "output": output, "surface": surface, "light": light, "channels": found, "clear": clear}
    return prepared


def show_channel(prepared, name):
    """Transforme chaque matière en écran lumineux qui montre un canal. `None` : la matière d'origine."""
    for entry in prepared.values():
        links, target = entry["tree"].links, entry["output"].inputs["Surface"]
        if name is None:
            if entry["surface"]:
                links.new(entry["surface"], target)
            continue
        value, color = entry["channels"][name], entry["light"].inputs["Color"]
        for link in list(color.links):
            links.remove(link)
        if isinstance(value, tuple):
            color.default_value = (*value, 1)
        else:
            links.new(value, color)
        links.new(entry["light"].outputs[0], target)


# --- Textures -------------------------------------------------------------------------------------


def bake_textures(bpy, job, detailed, light, prepared):
    """Calcule les canaux du modèle détaillé dans l'atlas du modèle allégé (le même objet s'il tient dans le budget)."""
    import numpy

    size = job["size"]
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 8
    scene.cycles.use_adaptive_sampling = False
    scene.cycles.use_denoising = False
    scene.render.use_persistent_data = False
    choose_device(bpy, job["device"])
    image = bpy.data.images.new("Canal", size, size, alpha=True, float_buffer=True, is_data=True)

    is_reduced = detailed is not light
    if is_reduced:
        screen = bpy.data.materials.new("Cible")
        screen.use_nodes = True
        targets = [screen]
        light_materials = list(light.data.materials)
        for index in range(len(light_materials)):
            light.data.materials[index] = screen
    else:
        targets = list(prepared)
    for material in targets:
        nodes = material.node_tree.nodes
        node = nodes.new("ShaderNodeTexImage")
        node.image = image
        for other in nodes:
            other.select = other == node
        nodes.active = node
    for item in scene.objects:
        item.hide_render = item not in (detailed, light)
        item.select_set(item in (detailed, light))
    bpy.context.view_layer.objects.active = light

    reach = max(light.dimensions) * 0.02
    options = SimpleNamespace(device=job["device"])

    def run(kind, **more):
        image.pixels.foreach_set(numpy.zeros(size * size * 4, numpy.float32))
        rays = {"use_selected_to_active": True, "cage_extrusion": reach, "max_ray_distance": reach * 2} if is_reduced else {}
        with_fallback(bpy, options, lambda: bpy.ops.object.bake(type=kind, use_clear=False, margin=8, margin_type="EXTEND", uv_layer="Atlas", **rays, **more))
        pixels = numpy.empty(size * size * 4, numpy.float32)
        image.pixels.foreach_get(pixels)
        return pixels.reshape(size, size, 4)

    show_channel(prepared, None)
    normal = run("NORMAL", normal_space="TANGENT")
    covered = normal[..., 3] > 0
    maps = {"normal": normal[..., :3]}
    for name in Channels.NAMES:
        values = {entry["channels"][name] if isinstance(entry["channels"][name], tuple) else None for entry in prepared.values()}
        if len(values) == 1 and None not in values:
            maps[name] = values.pop()  # La même valeur partout : inutile de la calculer pixel par pixel.
            continue
        show_channel(prepared, name)
        maps[name] = numpy.maximum(run("EMIT")[..., :3], 0)
    if is_reduced:
        for index, material in enumerate(light_materials):
            light.data.materials[index] = material
    return maps, covered


def to_srgb(numpy, values):
    values = numpy.clip(values, 0, 1)
    return numpy.where(values <= 0.0031308, values * 12.92, 1.055 * numpy.power(values, 1 / 2.4) - 0.055)


def final_materials(bpy, job, name, maps, covered, needed):
    """Matières glTF du modèle, une par type de transparence, qui partagent les mêmes textures."""
    import numpy

    size = job["size"]

    def full(value):
        return numpy.broadcast_to(numpy.asarray(value, numpy.float32), (size, size, 3)) if isinstance(value, tuple) else value

    def is_flat(value):
        """Canal uni : une simple valeur suffit, et le fichier s'allège d'une texture."""
        return isinstance(value, tuple) or numpy.ptp(value[covered], axis=0).max(initial=0) < 2 / 255

    def flat(value):
        return value if isinstance(value, tuple) else tuple(float(part) for part in value[covered].mean(axis=0))

    def save(suffix, color, alpha=None):
        rgba = numpy.ones((size, size, 4), numpy.float32)
        rgba[..., :3] = color
        # Zones vides à la teinte moyenne : pas de liseré, et une image plus légère.
        empty = ~covered if alpha is None else ~covered & (alpha <= 0)
        rgba[empty, :3] = numpy.asarray(color)[covered].mean(axis=0) if covered.any() else 0
        if alpha is not None:
            rgba[..., 3] = numpy.where(covered, alpha, 1)
        picture = bpy.data.images.new(f"{name}_{suffix}", size, size, alpha=alpha is not None)
        picture.pixels.foreach_set(numpy.clip(rgba, 0, 1).ravel())
        picture.file_format = "PNG"
        picture.pack()
        return picture

    alpha = full(maps["alpha"])[..., 0]
    glow = maps["emission"]
    peak = float(max(glow) if isinstance(glow, tuple) else glow.max())
    with_alpha = any(kind != "OPAQUE" for kind in needed)
    base = None if is_flat(maps["base"]) and not with_alpha else save("BaseColor", to_srgb(numpy, full(maps["base"])), alpha if with_alpha else None)
    rough, metal = maps["roughness"], maps["metallic"]
    surface = None
    if not (is_flat(rough) and is_flat(metal)):
        # Rangement imposé par glTF : la rugosité dans le vert, le métal dans le bleu.
        packed = numpy.dstack([numpy.ones((size, size), numpy.float32), full(rough)[..., 0], full(metal)[..., 0]])
        surface = save("RoughnessMetallic", packed)
        surface.colorspace_settings.name = "Non-Color"
    normal = None
    if numpy.abs(maps["normal"][covered] - (0.5, 0.5, 1)).max(initial=0) > 3 / 255:
        normal = save("Normal", maps["normal"])
        normal.colorspace_settings.name = "Non-Color"
    glowing = save("Emission", to_srgb(numpy, full(glow) / peak)) if peak > 1e-3 and not is_flat(glow) else None

    result = {}
    for kind in needed:
        material = bpy.data.materials.new(name if kind == "OPAQUE" else f"{name}_{kind.lower()}")
        material.use_nodes = True
        # Un verre se voit des deux côtés, et une feuille aussi.
        material.use_backface_culling = kind == "OPAQUE"
        tree = material.node_tree
        shader = next(node for node in tree.nodes if node.type == "BSDF_PRINCIPLED")

        def texture(picture):
            node = tree.nodes.new("ShaderNodeTexImage")
            node.image = picture
            return node

        shader.inputs["Base Color"].default_value = (*flat(maps["base"]), 1)
        shader.inputs["Roughness"].default_value = flat(rough)[0]
        shader.inputs["Metallic"].default_value = flat(metal)[0]
        if base:
            node = texture(base)
            tree.links.new(node.outputs["Color"], shader.inputs["Base Color"])
            if kind == "BLEND":
                tree.links.new(node.outputs["Alpha"], shader.inputs["Alpha"])
            elif kind == "MASK":
                cut = tree.nodes.new("ShaderNodeMath")
                cut.operation = "ROUND"  # L'export y reconnaît une découpe franche.
                tree.links.new(node.outputs["Alpha"], cut.inputs[0])
                tree.links.new(cut.outputs[0], shader.inputs["Alpha"])
        if surface:
            split = tree.nodes.new("ShaderNodeSeparateColor")
            tree.links.new(texture(surface).outputs["Color"], split.inputs[0])
            tree.links.new(split.outputs[1], shader.inputs["Roughness"])
            tree.links.new(split.outputs[2], shader.inputs["Metallic"])
        if normal:
            node = tree.nodes.new("ShaderNodeNormalMap")
            node.uv_map = "Atlas"
            tree.links.new(texture(normal).outputs["Color"], node.inputs["Color"])
            tree.links.new(node.outputs[0], shader.inputs["Normal"])
        if peak > 1e-3:
            shader.inputs["Emission Strength"].default_value = peak
            if glowing:
                tree.links.new(texture(glowing).outputs["Color"], shader.inputs["Emission Color"])
            else:
                shader.inputs["Emission Color"].default_value = (*(part / peak for part in flat(glow)), 1)
        result[kind] = material
    return result


def dress(numpy, item, kinds, materials):
    """Remplace les matières d'origine, et ne garde que les coordonnées de l'atlas."""
    mesh = item.data
    order = list(materials)
    slots = numpy.empty(len(mesh.polygons), numpy.int32)
    mesh.polygons.foreach_get("material_index", slots)
    table = numpy.array([order.index(kind) for kind in kinds], numpy.int32)
    mesh.materials.clear()
    for kind in order:
        mesh.materials.append(materials[kind])
    mesh.polygons.foreach_set("material_index", table[numpy.clip(slots, 0, len(table) - 1)])
    for name in [layer.name for layer in mesh.uv_layers if layer.name != "Atlas"]:
        mesh.uv_layers.remove(mesh.uv_layers[name])
    keep = {"position", "material_index", "sharp_face", "sharp_edge", "custom_normal", "Atlas"}
    for name in [entry.name for entry in mesh.attributes if not entry.is_internal and not entry.is_required and entry.name not in keep]:
        mesh.attributes.remove(mesh.attributes[name])


# --- Conversion complète --------------------------------------------------------------------------


def convert(bpy, job):
    import numpy

    warnings = []

    def warn(text):
        if text not in warnings:
            warnings.append(text)

    bpy.ops.wm.read_factory_settings(use_empty=True)
    slug, out = job["slug"], Path(job["out"])
    detailed = realize(bpy, job)
    source_triangles = triangles_of(detailed)
    light = simplify(bpy, detailed, slug, job["triangles"])
    total = triangles_of(light)
    if total > job["triangles"] * 1.1:
        warn(f"{total} triangles : l'allègement s'est arrêté avant les {job['triangles']} voulus.")
    if total >= source_triangles * 0.98:
        bpy.data.objects.remove(detailed)
        detailed = light  # Rien n'a été retiré : les textures se calculent sur le modèle lui-même.
    unwrap(bpy, light, job["size"])

    used = [material for material in dict.fromkeys(light.data.materials) if material]
    if not all(light.data.materials):
        blank = bpy.data.materials.new("Matière")
        used.append(blank)
        for item in {detailed, light}:
            for index, material in enumerate(item.data.materials):
                if not material:
                    item.data.materials[index] = blank
    prepared = prepare_materials(bpy, used, warn)
    maps, covered = bake_textures(bpy, job, detailed, light, prepared)
    if not covered.any():
        raise Refused("Aucune texture calculée : le modèle n'a pas de surface à déplier.")
    if detailed is not light:
        bpy.data.objects.remove(detailed)
    kinds = [prepared[material]["clear"] for material in light.data.materials]
    dress(numpy, light, kinds, final_materials(bpy, job, slug, maps, covered, sorted(set(kinds), key=("OPAQUE", "MASK", "BLEND").index)))

    levels = [light]
    if total > MIN_LOD_TRIANGLES:
        for ratio in LOD_RATIOS:
            lower = simplify(bpy, light, f"{slug}_LOD{len(levels)}", max(int(total * ratio), 60))
            if triangles_of(lower) > triangles_of(levels[-1]) * 0.75:
                bpy.data.objects.remove(lower)
                break
            levels.append(lower)
        if len(levels) > 1:
            light.name = light.data.name = f"{slug}_LOD0"

    render_thumbnail(bpy, job, light, out / f"{slug}.png")
    for item in bpy.context.scene.objects:
        item.select_set(item in levels)
    bpy.ops.export_scene.gltf(
        filepath=str(out / f"{slug}.glb"),
        export_format="GLB",
        use_selection=True,
        use_active_scene=True,  # Sinon, la scène d'origine du fichier partirait avec.
        export_animations=False,
        export_yup=True,
        export_image_format="WEBP" if job["format"] == "webp" else "AUTO",
        export_image_quality=88,
    )
    return {"sourceTriangles": source_triangles, "warnings": warnings}


def render_thumbnail(bpy, job, model, path):
    """Vignette de 256 × 256 sur fond transparent, vue de trois quarts."""
    from mathutils import Vector

    scene = bpy.context.scene
    for item in scene.objects:
        item.hide_render = item != model
    world = bpy.data.worlds.new("Studio")
    scene.world = world
    world.use_nodes = True
    background = next(node for node in world.node_tree.nodes if node.type == "BACKGROUND")
    background.inputs["Color"].default_value, background.inputs["Strength"].default_value = (0.75, 0.85, 1, 1), 0.7
    lamp = bpy.data.lights.new("Soleil", "SUN")
    lamp.energy, lamp.angle = 3.5, math.radians(12)
    sun = bpy.data.objects.new("Soleil", lamp)
    sun.rotation_euler = (math.radians(48), 0, math.radians(20))
    lens = bpy.data.cameras.new("Vignette")
    camera = bpy.data.objects.new("Vignette", lens)
    lens.angle = math.radians(28)
    direction = Vector((0.62, -1, 0.55)).normalized()
    camera.rotation_euler = direction.to_track_quat("Z", "Y").to_euler()
    for item in (sun, camera):
        scene.collection.objects.link(item)
    scene.camera = camera
    render = scene.render
    render.resolution_x = render.resolution_y = 256
    render.resolution_percentage = 100
    render.film_transparent = True
    bpy.context.view_layer.update()
    corners = [value for corner in model.bound_box for value in model.matrix_world @ Vector(corner)]
    place, _ = camera.camera_fit_coords(bpy.context.evaluated_depsgraph_get(), corners)
    camera.location = place + direction * (place.length * 0.06)
    lens.clip_start, lens.clip_end = max(place.length / 1000, 1e-4), place.length * 10 + 10
    render.engine = "CYCLES"
    scene.cycles.samples = 48
    try:
        scene.cycles.use_denoising = True
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
    except TypeError:
        scene.cycles.use_denoising = False
    scene.view_settings.view_transform = "Khronos PBR Neutral"
    render.image_settings.file_format, render.image_settings.color_mode = "PNG", "RGBA"
    render.filepath = str(path)
    with_fallback(bpy, SimpleNamespace(device=job["device"]), lambda: bpy.ops.render.render(write_still=True))
