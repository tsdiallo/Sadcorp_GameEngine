import { DataUtils, LinearFilter, RepeatWrapping, type DataTexture } from 'three/webgpu';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { AssetError } from './glb.ts';

/** Panorama HDR prêt à éclairer une scène, avec la place de son soleil. */
export interface Hdri {
  readonly texture: DataTexture;
  /** Hauteur du soleil photographié, en radians. */
  readonly sunElevation: number;
  /** Direction du soleil photographié, en radians : 0 = +Z, π/2 = +X. */
  readonly sunAzimuth: number;
  /** Luminance moyenne du ciel, soleil exclu. */
  readonly skyLuminance: number;
  /** Luminance moyenne du sol photographié. */
  readonly groundLuminance: number;
}

const SUN_LIMIT = 40; // luminance : au-delà, c'est le soleil et non le ciel

/** Trouve le soleil et mesure le ciel d'un panorama équirectangulaire (RGBA, première ligne au zénith). */
export function analyzePanorama(
  data: ArrayLike<number>,
  width: number,
  height: number,
  read: (value: number) => number = (value) => value,
): Omit<Hdri, 'texture'> {
  let [brightest, sunIndex] = [-1, 0];
  const [sky, ground] = [{ sum: 0, weight: 0 }, { sum: 0, weight: 0 }];
  for (let row = 0; row < height; row += 1) {
    const latitude = Math.PI * (0.5 - (row + 0.5) / height);
    const weight = Math.cos(latitude); // Les pôles sont étirés : ils comptent moins.
    const half = latitude > 0 ? sky : ground;
    for (let column = 0; column < width; column += 1) {
      const at = row * width + column;
      const luminance = 0.2126 * read(data[at * 4]!) + 0.7152 * read(data[at * 4 + 1]!) + 0.0722 * read(data[at * 4 + 2]!);
      if (luminance > brightest) [brightest, sunIndex] = [luminance, at];
      if (luminance > SUN_LIMIT) continue;
      half.sum += luminance * weight;
      half.weight += weight;
    }
  }
  const mean = ({ sum, weight }: { sum: number; weight: number }) => (weight > 0 ? sum / weight : 0);
  // Convention de Three.js : u = atan2(z, x) / 2π + 0,5.
  const around = (((sunIndex % width) + 0.5) / width - 0.5) * Math.PI * 2;
  return {
    sunElevation: Math.PI * (0.5 - (Math.floor(sunIndex / width) + 0.5) / height),
    sunAzimuth: Math.atan2(Math.cos(around), Math.sin(around)),
    skyLuminance: mean(sky),
    groundLuminance: mean(ground),
  };
}

/** Charge un panorama `.hdr` (Radiance). Lève une `AssetError` explicite si le fichier est refusé. */
export async function loadHdri(url: string): Promise<Hdri> {
  const response = await fetch(url);
  if (!response.ok) throw new AssetError('not-found', `HDRI introuvable : ${url} (HTTP ${response.status}).`);
  const loader = new HDRLoader();
  const buffer = await response.arrayBuffer();
  let texture: DataTexture;
  try {
    texture = loader.createDataTexture(buffer);
  } catch (error) {
    throw new AssetError('invalid', `Lecture du .hdr impossible : ${String(error)}`);
  }
  texture.wrapS = RepeatWrapping;
  texture.minFilter = texture.magFilter = LinearFilter;
  texture.needsUpdate = true;
  const { data, width, height } = texture.image as { data: Uint16Array; width: number; height: number };
  return { texture, ...analyzePanorama(data, width, height, DataUtils.fromHalfFloat) };
}
