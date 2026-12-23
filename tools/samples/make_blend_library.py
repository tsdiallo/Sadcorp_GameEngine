"""Fabrique une petite bibliothèque .blend CC0 qui rassemble les cas difficiles de l'import.

    python tools/samples/make_blend_library.py <dossier>

Sert à éprouver import_blender_library.py sans télécharger de vraie bibliothèque. Les fichiers de
`tools/samples/assets/` en viennent. Demande Blender 5.3, installé comme module Python (`pip install bpy`).
"""

import math
import sys
import uuid
import warnings
from pathlib import Path

import bpy

warnings.simplefilter("ignore", DeprecationWarning)
CATALOGS = {path: str(uuid.uuid5(uuid.NAMESPACE_URL, path)) for path in ("Scrapyard", "Scrapyard/Assembled", "Industrial", "FX")}


def mark(item, catalog, tags=(), license_name=""):
    item.asset_mark()
    item.asset_data.catalog_id = CATALOGS[catalog]
    item.asset_data.license = license_name
    for tag in tags:
        item.asset_data.tags.new(tag)


def add_mesh(name, build, *materials, collection=None):
    """Objet créé par un opérateur de Blender, rangé à part de la scène."""
    build()
    item = bpy.context.object
    item.name = item.data.name = name
    for material in materials:
        item.data.materials.append(material)
    if collection:
        for owner in list(item.users_collection):
            owner.objects.unlink(item)
        collection.objects.link(item)
    return item


def new_material(name):
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    nodes = material.node_tree.nodes
    return material, nodes, material.node_tree.links, next(node for node in nodes if node.type == "BSDF_PRINCIPLED")


def rust():
    """Métal peint et rouille, mélangés par un bruit en coordonnées d'objet. Le mélange est dans un groupe de nœuds."""
    group = bpy.data.node_groups.new("Rouille", "ShaderNodeTree")
    group.interface.new_socket("Surface", in_out="OUTPUT", socket_type="NodeSocketShader")
    group.interface.new_socket("Peinture", in_out="INPUT", socket_type="NodeSocketColor")
    nodes, links = group.nodes, group.links
    entry, end = nodes.new("NodeGroupInput"), nodes.new("NodeGroupOutput")
    place, noise, ramp = nodes.new("ShaderNodeTexCoord"), nodes.new("ShaderNodeTexNoise"), nodes.new("ShaderNodeValToRGB")
    paint, rusted, mix, bump = (nodes.new(f"ShaderNode{name}") for name in ("BsdfPrincipled", "BsdfPrincipled", "MixShader", "Bump"))
    noise.inputs["Scale"].default_value = 6
    noise.inputs["Detail"].default_value = 8
    ramp.color_ramp.elements[0].position, ramp.color_ramp.elements[1].position = 0.48, 0.56
    paint.inputs["Metallic"].default_value, paint.inputs["Roughness"].default_value = 1, 0.35
    rusted.inputs["Base Color"].default_value, rusted.inputs["Roughness"].default_value = (0.24, 0.07, 0.02, 1), 0.9
    bump.inputs["Strength"].default_value = 0.6
    links.new(place.outputs["Object"], noise.inputs["Vector"])
    links.new(noise.outputs[0], ramp.inputs[0])
    links.new(noise.outputs[0], bump.inputs["Height"])
    links.new(bump.outputs[0], rusted.inputs["Normal"])
    links.new(entry.outputs["Peinture"], paint.inputs["Base Color"])
    links.new(ramp.outputs[0], mix.inputs[0])
    links.new(paint.outputs[0], mix.inputs[1])
    links.new(rusted.outputs[0], mix.inputs[2])
    links.new(mix.outputs[0], end.inputs[0])

    def painted(name, color):
        material, nodes, links, shader = new_material(name)
        nodes.remove(shader)
        box = nodes.new("ShaderNodeGroup")
        box.node_tree = group
        box.inputs["Peinture"].default_value = (*color, 1)
        links.new(box.outputs[0], next(node for node in nodes if node.type == "OUTPUT_MATERIAL").inputs["Surface"])
        return material

    return painted


def new_geometry_nodes(name):
    tree = bpy.data.node_groups.new(name, "GeometryNodeTree")
    tree.is_modifier = True
    tree.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    tree.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    return tree, tree.nodes.new("NodeGroupInput"), tree.nodes.new("NodeGroupOutput")


def make_scrapyard(folder):
    """Un baril aux modificateurs non appliqués, un tas de ferraille en Geometry Nodes et un baril assemblé."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    painted = rust()

    barrel = add_mesh("Rusty Barrel", lambda: bpy.ops.mesh.primitive_cylinder_add(vertices=32, radius=0.29, depth=0.88, location=(3, 1, 2)), painted("Tôle bleue", (0.05, 0.16, 0.4)))
    barrel.modifiers.new("Arrondi", "BEVEL").width = 0.02
    mark(barrel, "Scrapyard", ["metal", "barrel"])

    sheet = add_mesh("Plaque", lambda: bpy.ops.mesh.primitive_cube_add(size=1, location=(9, 9, 0)), painted("Tôle rouge", (0.4, 0.05, 0.03)))
    sheet.scale = (0.5, 0.34, 0.03)
    sheet.modifiers.new("Arrondi", "BEVEL").segments = 4
    tree, _, end = new_geometry_nodes("Tas")
    disk, spread, copies, info, turn = (
        tree.nodes.new(name)
        for name in ("GeometryNodeMeshCircle", "GeometryNodeDistributePointsOnFaces", "GeometryNodeInstanceOnPoints", "GeometryNodeObjectInfo", "FunctionNodeRandomValue")
    )
    disk.fill_type = "NGON"
    disk.inputs["Radius"].default_value = 0.9
    spread.inputs["Density"].default_value = 110
    info.inputs["Object"].default_value = sheet
    info.inputs["As Instance"].default_value = True
    turn.data_type = "FLOAT_VECTOR"
    turn.inputs[0].default_value, turn.inputs[1].default_value = (-0.7, -0.7, 0), (0.7, 0.7, math.tau)
    tree.links.new(disk.outputs[0], spread.inputs[0])
    tree.links.new(spread.outputs["Points"], copies.inputs["Points"])
    tree.links.new(info.outputs["Geometry"], copies.inputs["Instance"])
    tree.links.new(turn.outputs[0], copies.inputs["Rotation"])
    tree.links.new(copies.outputs[0], end.inputs[0])
    pile = bpy.data.objects.new("Scrap Pile", bpy.data.meshes.new("Scrap Pile"))
    bpy.context.scene.collection.objects.link(pile)
    pile.modifiers.new("Tas", "NODES").node_group = tree
    mark(pile, "Scrapyard", ["metal", "pile"])

    # Collection : un baril instancié, une lampe à incandescence sous verre, un collider de travail à ignorer.
    lamp = bpy.data.collections.new("Barrel Lamp")
    bpy.context.scene.collection.children.link(lamp)
    base = barrel.copy()
    base.asset_clear()
    base.location = (0, 0, 0.44)
    lamp.objects.link(base)
    glow, _, _, shader = new_material("Ampoule")
    shader.inputs["Base Color"].default_value = (0.02, 0.02, 0.02, 1)
    shader.inputs["Emission Color"].default_value = (1, 0.45, 0.1, 1)
    shader.inputs["Emission Strength"].default_value = 6
    glass, _, _, shader = new_material("Verre")
    shader.inputs["Transmission Weight"].default_value = 1
    shader.inputs["Roughness"].default_value = 0.05
    add_mesh("Ampoule", lambda: bpy.ops.mesh.primitive_uv_sphere_add(radius=0.07, location=(0, 0, 1.0)), glow, collection=lamp)
    add_mesh("Cloche", lambda: bpy.ops.mesh.primitive_uv_sphere_add(radius=0.16, location=(0, 0, 1.0)), glass, collection=lamp)
    add_mesh("Gabarit", lambda: bpy.ops.mesh.primitive_cube_add(size=4), collection=lamp).hide_render = True
    mark(lamp, "Scrapyard/Assembled", ["light"])

    bpy.ops.wm.save_as_mainfile(filepath=str(folder / "scrapyard.blend"), compress=True)


def make_industrial(folder):
    """Un tuyau en courbe, et une texture d'image embarquée posée sur ses propres coordonnées UV."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    painted = rust()
    curve = bpy.data.curves.new("Pipe", "CURVE")
    curve.dimensions, curve.bevel_depth, curve.bevel_resolution, curve.resolution_u = "3D", 0.12, 6, 8
    path = curve.splines.new("BEZIER")
    path.bezier_points.add(2)
    for point, at in zip(path.bezier_points, ((0, 0, 0), (0, 0, 1.4), (1.6, 0, 1.4))):
        point.co, point.handle_left_type, point.handle_right_type = at, "AUTO", "AUTO"
    pipe = bpy.data.objects.new("Curved Pipe", curve)
    curve.materials.append(painted("Tuyau", (0.45, 0.3, 0.04)))
    bpy.context.scene.collection.objects.link(pipe)
    mark(pipe, "Industrial", ["metal", "pipe"], "CC0")

    image = bpy.data.images.new("Damier", 64, 64)
    image.generated_type = "COLOR_GRID"
    image.pack()
    material, nodes, links, shader = new_material("Imprimé")
    texture = nodes.new("ShaderNodeTexImage")
    texture.image = image
    links.new(texture.outputs["Color"], shader.inputs["Base Color"])
    crate = add_mesh("Printed Case", lambda: bpy.ops.mesh.primitive_cube_add(size=0.6, location=(5, 0, 0)), material)
    crate.scale.x = -1.5  # Échelle négative : les faces ne doivent pas finir à l'envers.
    mark(crate, "Industrial", ["case"])

    # Sous une autre licence que le reste : à exclure.
    other = add_mesh("Borrowed Sign", lambda: bpy.ops.mesh.primitive_plane_add(), material)
    mark(other, "Industrial", [], "CC-BY-4.0")
    bpy.ops.wm.save_as_mainfile(filepath=str(folder / "industrial" / "pipes.blend"), compress=True)


def make_effects(folder):
    """Ce que le moteur ne sait pas afficher : volume, brouillard en boîte, étincelles."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    smoke = bpy.data.objects.new("Smoke Plume", bpy.data.volumes.new("Fumée"))
    bpy.context.scene.collection.objects.link(smoke)
    mark(smoke, "FX", ["smoke"])

    material, nodes, links, shader = new_material("Brouillard")
    nodes.remove(shader)
    links.new(nodes.new("ShaderNodeVolumePrincipled").outputs[0], next(node for node in nodes if node.type == "OUTPUT_MATERIAL").inputs["Volume"])
    mark(add_mesh("Fog Box", lambda: bpy.ops.mesh.primitive_cube_add(), material), "FX", ["fog"])

    sparks = add_mesh("Sparks", lambda: bpy.ops.mesh.primitive_plane_add(size=0.2))
    sparks.modifiers.new("Étincelles", "PARTICLE_SYSTEM")
    mark(sparks, "FX", ["fire"])

    tree, _, end = new_geometry_nodes("Fumée procédurale")
    cube = tree.nodes.new("GeometryNodeVolumeCube")
    tree.links.new(cube.outputs[0], end.inputs[0])
    mist = add_mesh("Procedural Mist", lambda: bpy.ops.mesh.primitive_plane_add())
    mist.modifiers.new("Fumée", "NODES").node_group = tree
    mark(mist, "FX", ["smoke"])
    bpy.ops.wm.save_as_mainfile(filepath=str(folder / "fx.blend"), compress=True)


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    folder = Path(sys.argv[1]).resolve()
    (folder / "industrial").mkdir(parents=True, exist_ok=True)
    lines = "\n".join(f"{key}:{path}:{path.replace('/', '-')}" for path, key in CATALOGS.items())
    (folder / "blender_assets.cats.txt").write_text(f"VERSION 1\n\n{lines}\n", encoding="utf-8")
    for make in (make_scrapyard, make_industrial, make_effects):
        make(folder)
    print(f"✓ {folder}")


if __name__ == "__main__":
    main()
