import { THREE } from '@engine';

export type LightingId = 'golden' | 'noon' | 'neutral';

type Rgb = readonly [number, number, number];

export interface Lighting {
  readonly label: string;
  readonly background: string;
  readonly floor: string;
  readonly sun: {
    readonly color: string;
    readonly intensity: number;
    /** Degrés au-dessus de l'horizon. */
    readonly elevation: number;
    /** Degrés autour de la verticale ; 0 = derrière la caméra, négatif = à gauche. */
    readonly azimuth: number;
    /** Flou du bord des ombres. */
    readonly softness: number;
  };
  readonly environmentIntensity: number;
  /** Lumière reçue depuis une direction (y vers le haut), en valeurs linéaires. */
  readonly radiance: (x: number, y: number, z: number) => Rgb;
}

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

function sky(ground: Rgb, horizon: Rgb, zenith: Rgb): Lighting['radiance'] {
  return (_x, y) =>
    y < 0 ? mix(horizon, ground, Math.min(1, -y * 6)) : mix(horizon, zenith, Math.sqrt(y));
}

/** Deux panneaux latéraux et un plafonnier dans une pièce grise. */
const softboxes: Lighting['radiance'] = (x, y, z) => {
  if (y > 0.82) return [3.2, 3.2, 3.2];
  if (Math.abs(y - 0.25) < 0.4 && Math.abs(x) > 0.72) return x < 0 ? [2.8, 2.8, 2.8] : [1.5, 1.5, 1.5];
  if (Math.abs(y - 0.3) < 0.25 && z > 0.8) return [1.1, 1.1, 1.1];
  return y < 0 ? [0.22, 0.22, 0.22] : [0.42, 0.42, 0.42];
};

export const LIGHTINGS: Readonly<Record<LightingId, Lighting>> = {
  golden: {
    label: 'Soleil rasant doré',
    background: '#8d7766',
    floor: '#8f8a83',
    sun: { color: '#ffc58a', intensity: 4.6, elevation: 14, azimuth: -52, softness: 3 },
    environmentIntensity: 0.75,
    radiance: sky([0.16, 0.13, 0.11], [1.15, 0.78, 0.52], [0.3, 0.36, 0.5]),
  },
  noon: {
    label: 'Midi extérieur net',
    background: '#a9c3d9',
    floor: '#8d8a84',
    sun: { color: '#fff7ea', intensity: 4.6, elevation: 62, azimuth: -35, softness: 1 },
    environmentIntensity: 0.85,
    radiance: sky([0.32, 0.3, 0.27], [0.95, 1.05, 1.15], [0.24, 0.46, 0.95]),
  },
  neutral: {
    label: 'Studio neutre',
    background: '#8c8c8c',
    floor: '#6e6e6e',
    sun: { color: '#ffffff', intensity: 1.7, elevation: 48, azimuth: -40, softness: 6 },
    environmentIntensity: 1,
    radiance: softboxes,
  },
};

/** Environnement équirectangulaire calculé : nécessaire aux reflets des métaux, sans fichier HDR. */
export function createEnvironment({ radiance }: Lighting): THREE.DataTexture {
  const width = 256;
  const height = 128;
  const data = new Uint16Array(width * height * 4);
  const half = THREE.DataUtils.toHalfFloat;
  for (let row = 0; row < height; row += 1) {
    const latitude = ((row + 0.5) / height - 0.5) * Math.PI; // première ligne : bas de la sphère
    for (let column = 0; column < width; column += 1) {
      const longitude = ((column + 0.5) / width - 0.5) * 2 * Math.PI;
      const [r, g, b] = radiance(
        Math.cos(latitude) * Math.cos(longitude),
        Math.sin(latitude),
        Math.cos(latitude) * Math.sin(longitude),
      );
      data.set([half(r), half(g), half(b), half(1)], (row * width + column) * 4);
    }
  }
  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.HalfFloatType);
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.colorSpace = THREE.LinearSRGBColorSpace;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}
