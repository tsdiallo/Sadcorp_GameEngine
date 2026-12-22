import validator from 'gltf-validator';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { buildAsset, type AssetLod } from '../engine/assets/build-asset.ts';
import type { Collider, Point3 } from '../engine/assets/collider.ts';
import { assertLoadable, AssetError, readGlbJson, type GltfJson } from '../engine/assets/glb.ts';

export interface AssetBudget {
  /** Triangles du niveau le plus détaillé. */
  readonly maxTriangles: number;
  readonly maxBytes: number;
}

export const DEFAULT_BUDGET: AssetBudget = { maxTriangles: 50_000, maxBytes: 10_000_000 };

/** Au-delà, l'asset a sans doute été exporté dans une autre unité que le mètre. */
const PLAUSIBLE_SIZE = { min: 0.02, max: 50 };

export interface AssetAlert {
  readonly level: 'warning' | 'error';
  readonly code: string;
  readonly message: string;
}

export interface AssetReport {
  readonly file: string;
  readonly status: 'ok' | 'warning' | 'error';
  readonly sizeBytes: number;
  readonly sizeMb: number;
  readonly budget: AssetBudget;
  /** Les champs suivants valent `null` si le fichier n'a pas pu être lu. */
  readonly triangles: number | null;
  readonly lods: readonly AssetLod[] | null;
  readonly dimensions: { readonly width: number; readonly height: number; readonly depth: number } | null;
  readonly bbox: { readonly min: Point3; readonly max: Point3 } | null;
  readonly collider: Collider | null;
  readonly materials: { readonly count: number; readonly pbr: boolean } | null;
  readonly textures: number | null;
  readonly animations: number | null;
  readonly validation: { readonly errors: number; readonly warnings: number } | null;
  readonly alerts: readonly AssetAlert[];
}

const round = (value: number) => Math.round(value * 10_000) / 10_000 + 0;

/** Arrondit tous les nombres au dixième de millimètre pour un JSON lisible. */
function rounded<T>(value: T): T {
  return JSON.parse(JSON.stringify(value), (_key, item: unknown) =>
    typeof item === 'number' ? round(item) : item,
  ) as T;
}

/**
 * Copie du .glb sans images ni matériaux : Node ne sait pas décoder les images,
 * et la géométrie suffit pour mesurer l'asset avec le code du moteur.
 */
function geometryOnly(bytes: Uint8Array, json: GltfJson): ArrayBuffer {
  const stripped = structuredClone(json);
  delete stripped.images;
  delete stripped.textures;
  delete stripped.materials;
  for (const mesh of stripped.meshes ?? []) {
    for (const primitive of mesh.primitives) delete primitive.material;
  }
  const encoded = new TextEncoder().encode(JSON.stringify(stripped));
  const jsonLength = Math.ceil(encoded.length / 4) * 4;
  const source = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const binaryChunk = bytes.subarray(20 + source.getUint32(12, true));

  const output = new Uint8Array(20 + jsonLength + binaryChunk.length).fill(0x20);
  output.set(bytes.subarray(0, 20));
  output.set(encoded, 20);
  output.set(binaryChunk, 20 + jsonLength);
  const header = new DataView(output.buffer);
  header.setUint32(8, output.length, true);
  header.setUint32(12, jsonLength, true);
  return output.buffer;
}

function inspectMaterials(json: GltfJson): { count: number; pbr: boolean } {
  const materials = json.materials ?? [];
  const primitives = (json.meshes ?? []).flatMap((mesh) => mesh.primitives);
  const pbr =
    primitives.length > 0 &&
    primitives.every(({ material }) => {
      const definition = material === undefined ? undefined : materials[material];
      return definition !== undefined && !definition.extensions?.KHR_materials_unlit;
    });
  return { count: materials.length, pbr };
}

export async function inspectAsset(
  file: string,
  bytes: Uint8Array,
  budget: AssetBudget = DEFAULT_BUDGET,
): Promise<AssetReport> {
  const alerts: AssetAlert[] = [];
  const warn = (code: string, message: string) => alerts.push({ level: 'warning', code, message });
  const report: AssetReport = {
    file,
    status: 'error',
    sizeBytes: bytes.byteLength,
    sizeMb: Math.round(bytes.byteLength / 10_000) / 100,
    budget,
    triangles: null,
    lods: null,
    dimensions: null,
    bbox: null,
    collider: null,
    materials: null,
    textures: null,
    animations: null,
    validation: null,
    alerts,
  };

  if (bytes.byteLength > budget.maxBytes) {
    warn('file-size', `Fichier de ${report.sizeMb} Mo, budget de ${budget.maxBytes / 1e6} Mo.`);
  }

  try {
    const json = readGlbJson(bytes);
    assertLoadable(json);

    const { issues } = await validator.validateBytes(bytes, { maxIssues: 1000 });
    const errors = issues.messages.filter(({ severity }) => severity === 0);
    for (const { code, message, pointer } of errors.slice(0, 5)) {
      alerts.push({ level: 'error', code: `gltf:${code}`, message: pointer ? `${message} (${pointer})` : message });
    }

    const gltf = await new GLTFLoader().parseAsync(geometryOnly(bytes, json), '');
    const asset = buildAsset(gltf);
    const { x: width, y: height, z: depth } = asset.dimensions;
    const triangles = asset.lods[0]!.triangles;
    const materials = inspectMaterials(json);

    if (triangles > budget.maxTriangles) {
      warn('triangles', `${triangles} triangles, budget de ${budget.maxTriangles}.`);
    }
    if (!materials.pbr) {
      warn('materials', 'Au moins une partie du modèle n’a pas de matériau PBR.');
    }
    const largest = Math.max(width, height, depth);
    if (largest > PLAUSIBLE_SIZE.max || largest < PLAUSIBLE_SIZE.min) {
      warn('scale', `Plus grande dimension : ${round(largest)} m. Vérifie l’unité utilisée à l’export (mètre attendu).`);
    }

    return {
      ...report,
      status: errors.length > 0 ? 'error' : alerts.length > 0 ? 'warning' : 'ok',
      triangles,
      lods: asset.lods,
      dimensions: rounded({ width, height, depth }),
      bbox: rounded(asset.sourceBounds),
      collider: rounded(asset.collider),
      materials,
      textures: json.textures?.length ?? 0,
      animations: asset.animations.length,
      validation: { errors: issues.numErrors, warnings: issues.numWarnings },
    };
  } catch (error) {
    const code = error instanceof AssetError ? error.code : 'invalid';
    alerts.push({ level: 'error', code, message: error instanceof Error ? error.message : String(error) });
    return report;
  }
}
