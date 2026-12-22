/** Lecture du conteneur .glb, sans dépendance : utilisable dans le navigateur comme sous Node. */

export type AssetErrorCode =
  | 'not-found'
  | 'not-glb'
  | 'compressed'
  | 'unsupported-extension'
  | 'external-resource'
  | 'invalid'
  | 'empty';

/** Asset refusé. Le message est destiné à la personne qui a fourni le fichier. */
export class AssetError extends Error {
  readonly code: AssetErrorCode;

  constructor(code: AssetErrorCode, message: string) {
    super(message);
    this.name = 'AssetError';
    this.code = code;
  }
}

/** Sous-ensemble du JSON glTF lu par le moteur et ses outils. */
export interface GltfJson {
  extensionsUsed?: string[];
  extensionsRequired?: string[];
  buffers?: { uri?: string }[];
  images?: { uri?: string }[];
  textures?: unknown[];
  materials?: { extensions?: Record<string, unknown> }[];
  meshes?: { primitives: { material?: number }[] }[];
}

const MAGIC = 0x46546c67; // « glTF »
const JSON_CHUNK = 0x4e4f534a;

export function readGlbJson(bytes: Uint8Array): GltfJson {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 20 || view.getUint32(0, true) !== MAGIC) {
    throw new AssetError('not-glb', "Ce fichier n'est pas un .glb.");
  }
  if (view.getUint32(4, true) !== 2) {
    throw new AssetError('not-glb', 'Seule la version 2 du format glTF est prise en charge.');
  }
  const jsonLength = view.getUint32(12, true);
  if (view.getUint32(16, true) !== JSON_CHUNK || 20 + jsonLength > bytes.byteLength) {
    throw new AssetError('invalid', 'Fichier .glb tronqué ou corrompu.');
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength))) as GltfJson;
  } catch {
    throw new AssetError('invalid', 'Fichier .glb corrompu : son contenu JSON est illisible.');
  }
}

const COMPRESSION: Readonly<Record<string, string>> = {
  KHR_draco_mesh_compression: 'Draco',
  EXT_meshopt_compression: 'Meshopt',
  KHR_meshopt_compression: 'Meshopt',
  KHR_texture_basisu: 'KTX2',
};

const SUPPORTED_EXTENSIONS =
  /^(KHR_materials_\w+|KHR_texture_transform|KHR_mesh_quantization|KHR_lights_punctual|EXT_materials_bump|EXT_texture_(webp|avif))$/;

/** Refuse, avec une cause claire, ce que le chargeur ne saurait pas restituer fidèlement. */
export function assertLoadable(json: GltfJson): void {
  const used = new Set([...(json.extensionsUsed ?? []), ...(json.extensionsRequired ?? [])]);

  const compression = new Set([...used].flatMap((name) => COMPRESSION[name] ?? []));
  if (compression.size > 0) {
    throw new AssetError(
      'compressed',
      `Compression ${[...compression].join(' et ')} non prise en charge : réexporte le fichier sans compression.`,
    );
  }

  const unsupported = (json.extensionsRequired ?? []).filter((name) => !SUPPORTED_EXTENSIONS.test(name));
  // Facultative ou non, l'instanciation GPU changerait le nombre d'objets et l'encombrement.
  if (used.has('EXT_mesh_gpu_instancing')) unsupported.push('EXT_mesh_gpu_instancing');
  if (unsupported.length > 0) {
    throw new AssetError(
      'unsupported-extension',
      `Extension glTF non prise en charge : ${[...new Set(unsupported)].join(', ')}.`,
    );
  }

  const external = [...(json.buffers ?? []), ...(json.images ?? [])].find(
    ({ uri }) => uri !== undefined && !uri.startsWith('data:'),
  );
  if (external) {
    throw new AssetError(
      'external-resource',
      `Le fichier dépend d'une ressource externe (${external.uri}) : intègre-la au .glb à l'export.`,
    );
  }
}
