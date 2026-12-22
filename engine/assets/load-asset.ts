import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { buildAsset, type AssetOptions, type GameAsset } from './build-asset.ts';
import { assertLoadable, AssetError, readGlbJson } from './glb.ts';

async function download(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new AssetError('not-found', `Asset introuvable : ${url} (HTTP ${response.status}).`);
  }
  return response.arrayBuffer();
}

/**
 * Charge un `.glb` (URL ou contenu) et le normalise : mètres, base posée en y = 0,
 * collider et LOD prêts. Lève une `AssetError` explicite si le fichier est refusé.
 */
export async function loadAsset(
  source: string | ArrayBuffer,
  options: AssetOptions = {},
): Promise<GameAsset> {
  const buffer = typeof source === 'string' ? await download(source) : source;
  assertLoadable(readGlbJson(new Uint8Array(buffer)));
  const gltf = await new GLTFLoader().parseAsync(buffer, '').catch((error: unknown) => {
    throw new AssetError('invalid', `Lecture du .glb impossible : ${String(error)}`);
  });
  return buildAsset(gltf, options);
}
