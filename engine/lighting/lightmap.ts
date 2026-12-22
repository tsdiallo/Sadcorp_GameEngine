import { LinearFilter, Mesh, SRGBColorSpace, TextureLoader, type Material, type MeshStandardMaterial, type Node, type Object3D, type Texture } from 'three/webgpu';
import { texture, uv } from 'three/tsl';
import { BakedMaterial } from './baked-material.ts';

/** Fichier `.lightmap.json` écrit par `tools/bake_cycles.py`. Les chemins partent de son dossier. */
export interface LightmapData {
  readonly version: 1;
  /** Copie du modèle, avec les coordonnées UV de la lightmap en plus. */
  readonly model: string;
  readonly map: string;
  /** Jeu de coordonnées UV à lire, de 1 à 3. */
  readonly channel: number;
  /** Lumière représentée par un pixel blanc. */
  readonly range: number;
  /** Lumière utilisée pour le bake, pour information. */
  readonly light: string;
  /** Rotation du décor dans le niveau lors du bake, en degrés autour de la verticale. */
  readonly heading: number;
}

const isFileName = (value: unknown): boolean => typeof value === 'string' && /^[^/\\:]+$/.test(value);

/** Vérifie un `.lightmap.json`. Lève une erreur qui nomme le champ fautif. */
export function parseLightmap(source: unknown): LightmapData {
  const data = (typeof source === 'object' && source !== null ? source : {}) as Partial<Record<keyof LightmapData, unknown>>;
  const rules: Readonly<Record<keyof LightmapData, boolean>> = {
    version: data.version === 1,
    model: isFileName(data.model),
    map: isFileName(data.map),
    channel: [1, 2, 3].includes(data.channel as number),
    range: Number.isFinite(data.range) && (data.range as number) > 0,
    light: typeof data.light === 'string',
    heading: Number.isFinite(data.heading),
  };
  const wrong = Object.entries(rules).flatMap(([name, isValid]) => (isValid ? [] : [name]));
  if (wrong.length) throw new Error(`champs invalides : ${wrong.join(', ')}`);
  return data as unknown as LightmapData;
}

/** Lit la description d'une lightmap et son image. */
export async function readLightmap(url: string): Promise<{ data: LightmapData; map: Texture; model: string }> {
  const response = await fetch(url);
  // Un serveur de développement répond par la page d'accueil quand un fichier manque.
  if (!response.ok || response.headers.get('Content-Type')?.startsWith('text/html')) throw new Error('fichier introuvable');
  const data = parseLightmap(await response.json());
  const at = (file: string) => new URL(encodeURIComponent(file), new URL(url, document.baseURI)).href;
  const map = await new TextureLoader().loadAsync(at(data.map)).catch(() => {
    throw new Error(`image illisible (${data.map})`);
  });
  map.flipY = false;
  map.colorSpace = SRGBColorSpace;
  // Pas de mipmaps : de loin, les zones voisines de l'image baveraient les unes sur les autres.
  map.generateMipmaps = false;
  map.minFilter = map.magFilter = LinearFilter;
  return { data, map, model: at(data.model) };
}

/** Habille un modèle de sa lightmap. Un matériau sans éclairage reste tel quel. */
export function applyLightmap(root: Object3D, map: Texture, { channel, range }: Pick<LightmapData, 'channel' | 'range'>): void {
  // Cycles donne la luminance d'une surface blanche ; Three.js attend l'éclairement, π fois plus grand.
  const irradiance = texture(map, uv(channel)).rgb.mul(range * Math.PI) as unknown as Node<'vec3'>;
  const dressed = new Map<Material, Material>();
  const dress = (material: Material): Material => {
    if (!(material as Partial<MeshStandardMaterial>).isMeshStandardMaterial) return material;
    let next = dressed.get(material);
    if (!next) {
      next = BakedMaterial.from(material, irradiance);
      // L'asset libère les textures qu'il trouve sur ses matériaux.
      (next as BakedMaterial).lightMap = map;
      dressed.set(material, next);
      material.dispose();
    }
    return next;
  };
  root.traverse((part) => {
    if (!(part instanceof Mesh)) return;
    part.material = Array.isArray(part.material) ? part.material.map(dress) : dress(part.material as Material);
  });
}
