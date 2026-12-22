import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { buildAsset, type AssetOptions, type GameAsset } from './build-asset.ts';
import { assertLoadable, AssetError, readGlbJson } from './glb.ts';
import { applyLightmap, readLightmap } from '../lighting/lightmap.ts';

export interface LoadAssetOptions extends AssetOptions {
  /**
   * Lumière précalculée : adresse du `.lightmap.json` écrit par `tools/bake_cycles.py`. Si elle manque ou ne se
   * lit pas, le modèle d'origine est chargé et garde l'éclairage dynamique.
   */
  readonly lightmap?: string;
}

async function download(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new AssetError('not-found', `Asset introuvable : ${url} (HTTP ${response.status}).`);
  }
  return response.arrayBuffer();
}

/** Modèle avec sa lumière précalculée, ou `null` s'il faut se contenter de l'éclairage dynamique. */
async function loadBaked(url: string, options: AssetOptions): Promise<GameAsset | null> {
  try {
    const { data, map, model } = await readLightmap(url);
    try {
      const asset = await loadAsset(model, options);
      applyLightmap(asset.object, map, data);
      return { ...asset, lightmap: data };
    } catch (error) {
      map.dispose();
      throw error;
    }
  } catch (error) {
    console.warn(`Lumière précalculée ignorée (${url}) : ${(error as Error).message}. Éclairage dynamique à la place.`);
    return null;
  }
}

/**
 * Charge un `.glb` (URL ou contenu) et le normalise : mètres, base posée en y = 0,
 * collider et LOD prêts. Lève une `AssetError` explicite si le fichier est refusé.
 */
export async function loadAsset(
  source: string | ArrayBuffer,
  { lightmap, ...options }: LoadAssetOptions = {},
): Promise<GameAsset> {
  if (lightmap !== undefined) {
    const baked = await loadBaked(lightmap, options);
    if (baked) return baked;
  }
  const buffer = typeof source === 'string' ? await download(source) : source;
  assertLoadable(readGlbJson(new Uint8Array(buffer)));
  const gltf = await new GLTFLoader().parseAsync(buffer, '').catch((error: unknown) => {
    throw new AssetError('invalid', `Lecture du .glb impossible : ${String(error)}`);
  });
  return buildAsset(gltf, options);
}
