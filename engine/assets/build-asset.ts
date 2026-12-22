import { Box3, Group, LOD, Vector3 } from 'three';
import type { AnimationClip, Material, Mesh, Object3D, SkinnedMesh, Texture } from 'three';
import { createCollider, type Collider, type ColliderKind, type Point3 } from './collider.ts';
import { AssetError } from './glb.ts';
import type { LightmapData } from '../lighting/lightmap.ts';

export interface AssetOptions {
  /** Hauteur voulue en mètres. Sans elle, l'échelle du fichier est conservée (glTF : 1 unité = 1 m). */
  readonly height?: number;
  readonly collider?: ColliderKind;
}

export interface AssetLod {
  readonly level: number;
  readonly triangles: number;
}

export interface GameAsset {
  /** Visuel prêt à ajouter à la scène : origine au centre de la base, face vers +Z. */
  readonly object: Group;
  /** Largeur (x), hauteur (y) et profondeur (z) en mètres. */
  readonly dimensions: Point3;
  /** Encombrement tel qu'écrit dans le fichier, avant mise à l'échelle et recentrage. */
  readonly sourceBounds: { readonly min: Point3; readonly max: Point3 };
  readonly collider: Collider;
  /** Du plus détaillé au plus simple ; un seul élément si le fichier n'a pas de LOD. */
  readonly lods: readonly AssetLod[];
  readonly animations: readonly AnimationClip[];
  /** Présent quand l'objet affiche une lumière précalculée. */
  readonly lightmap?: LightmapData;
  /** Libère géométries, matériaux et textures. L'asset n'est plus utilisable ensuite. */
  dispose(): void;
}

interface LodNode {
  readonly level: number;
  readonly node: Object3D;
}

/** `Caisse_LOD1` → base « caisse », niveau 1. Accepte le suffixe « .001 » des doublons Blender. */
export function parseLodName(name: string): { base: string; level: number } | null {
  const match = /^(?:(.*)[_\-. ])?LOD_?(\d+)(\.\d+)?$/i.exec(name);
  if (!match) return null;
  return { base: `${match[1] ?? ''}${match[3] ?? ''}`.toLowerCase(), level: Number(match[2]) };
}

/** Three.js retire les points des noms ; il garde alors l'original dans `userData.name`. */
function originalName(object: Object3D): string {
  const { name } = object.userData as { name?: unknown };
  return typeof name === 'string' ? name : object.name;
}

function isMesh(object: Object3D): object is Mesh {
  return (object as Partial<Mesh>).isMesh === true;
}

function meshesIn(root: Object3D): Mesh[] {
  const meshes: Mesh[] = [];
  root.traverse((object) => {
    if (isMesh(object)) meshes.push(object);
  });
  return meshes;
}

function countTriangles(meshes: readonly Mesh[]): number {
  return meshes.reduce((total, { geometry }) => {
    const vertices = geometry.index?.count ?? geometry.getAttribute('position').count;
    return total + Math.floor(vertices / 3);
  }, 0);
}

/** Boîte exacte, sommet par sommet, squelette appliqué. */
function measure(meshes: readonly Mesh[]): Box3 {
  const box = new Box3();
  const vertex = new Vector3();
  for (const mesh of meshes) {
    const { count } = mesh.geometry.getAttribute('position');
    for (let i = 0; i < count; i += 1) {
      box.expandByPoint(mesh.getVertexPosition(i, vertex).applyMatrix4(mesh.matrixWorld));
    }
  }
  return box;
}

/** Regroupe les nœuds LOD par objet, du plus détaillé au plus simple. */
function collectLods(root: Object3D): LodNode[][] {
  const groups = new Map<string, LodNode[]>();
  const visit = (object: Object3D) => {
    const lod = parseLodName(originalName(object));
    if (lod) {
      const group = groups.get(lod.base) ?? [];
      group.push({ level: lod.level, node: object });
      groups.set(lod.base, group);
      return; // Le contenu d'un niveau lui appartient en entier.
    }
    object.children.forEach(visit);
  };
  visit(root);
  return [...groups.values()].map((group) => group.sort((a, b) => a.level - b.level));
}

/** Niveau affiché quand on demande `level` : le plus simple disponible sans le dépasser. */
function nodeAtLevel(group: readonly LodNode[], level: number): Object3D {
  return (group.findLast((entry) => entry.level <= level) ?? group[0]!).node;
}

/** Distance d'apparition d'un niveau, en multiple de la plus grande dimension de l'asset. */
function lodDistance(index: number, largestDimension: number): number {
  return index === 0 ? 0 : largestDimension * 10 * 2.5 ** (index - 1);
}

function installLods(groups: readonly LodNode[][], largestDimension: number): void {
  for (const group of groups) {
    if (group.length < 2) continue;
    const parent = group[0]!.node.parent!;
    const lod = new LOD();
    // `Roue_AVG_LOD0` → « Roue_AVG » : le jeu peut retrouver une pièce par son nom et l'animer.
    lod.name = originalName(group[0]!.node).replace(/[_\-. ]?LOD_?\d+(\.\d+)?$/i, '');
    // La distance à la caméra se mesure depuis le LOD : on le place au centre de l'objet.
    const center = measure(meshesIn(group[0]!.node)).getCenter(new Vector3());
    lod.position.copy(parent.worldToLocal(center));
    parent.add(lod);
    lod.updateWorldMatrix(true, false);
    group.forEach(({ node }, index) => {
      lod.attach(node);
      lod.addLevel(node, lodDistance(index, largestDimension));
    });
  }
}

function disposeMaterial(material: Material): void {
  for (const value of Object.values(material)) {
    if ((value as Partial<Texture> | null)?.isTexture) (value as Texture).dispose();
  }
  material.dispose();
}

const toPoint = ({ x, y, z }: Vector3): Point3 => ({ x, y, z });

/**
 * Normalise une scène glTF. Partagé par le jeu et `npm run check-asset` : les mesures
 * du rapport sont donc celles de l'asset en jeu.
 */
export function buildAsset(
  source: { readonly scene: Object3D; readonly animations: AnimationClip[] },
  options: AssetOptions = {},
): GameAsset {
  const { scene, animations } = source;
  // Lumières et caméras d'un fichier Blender n'ont pas leur place dans la scène du jeu.
  const intruders: Object3D[] = [];
  scene.traverse((object) => {
    if ('isLight' in object || 'isCamera' in object) intruders.push(object);
  });
  for (const intruder of intruders) {
    // On garde le nœud s'il porte aussi de la géométrie.
    if (meshesIn(intruder).length === 0) intruder.removeFromParent();
  }

  scene.updateWorldMatrix(true, true);
  const allMeshes = meshesIn(scene);
  const groups = collectLods(scene);
  const lodMeshes = new Set(groups.flatMap((group) => group.flatMap(({ node }) => meshesIn(node))));
  const sharedMeshes = allMeshes.filter((mesh) => !lodMeshes.has(mesh));
  const meshesAt = (level: number) => [
    ...sharedMeshes,
    ...groups.flatMap((group) => meshesIn(nodeAtLevel(group, level))),
  ];

  const levels = [...new Set(groups.flatMap((group) => group.map(({ level }) => level)))].sort((a, b) => a - b);
  if (levels.length === 0) levels.push(0);

  const box = measure(meshesAt(levels[0]!));
  if (box.isEmpty()) throw new AssetError('empty', 'Le fichier ne contient aucune géométrie affichable.');
  const size = box.getSize(new Vector3());
  if (!Number.isFinite(size.x + size.y + size.z)) {
    throw new AssetError('invalid', 'La géométrie contient des coordonnées invalides.');
  }

  let scale = 1;
  if (options.height !== undefined) {
    if (!(options.height > 0) || size.y === 0) {
      throw new RangeError(`Hauteur cible inapplicable : ${options.height}`);
    }
    scale = options.height / size.y;
  }

  // Les distances de LOD sont en mètres finaux, les positions en unités du fichier.
  installLods(groups, Math.max(size.x, size.y, size.z) * scale);

  const pivot = new Group();
  const center = box.getCenter(new Vector3());
  pivot.scale.setScalar(scale);
  pivot.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
  pivot.add(scene);
  const object = new Group();
  object.add(pivot);

  for (const mesh of allMeshes) {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
  }

  const dimensions = toPoint(size.multiplyScalar(scale));
  const hasSkeleton = allMeshes.some((mesh) => (mesh as Partial<SkinnedMesh>).isSkinnedMesh === true);
  return {
    object,
    dimensions,
    sourceBounds: { min: toPoint(box.min), max: toPoint(box.max) },
    collider: createCollider(dimensions, options.collider, hasSkeleton),
    lods: levels.map((level) => ({ level, triangles: countTriangles(meshesAt(level)) })),
    animations,
    dispose() {
      object.removeFromParent();
      for (const mesh of allMeshes) {
        mesh.geometry.dispose();
        [mesh.material].flat().forEach(disposeMaterial);
      }
    },
  };
}
