import {
  Color,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  MathUtils,
  MeshStandardNodeMaterial,
  RepeatWrapping,
} from 'three/webgpu';
import { attribute, bumpMap, float, mix, positionWorld, smoothstep, texture, uniform, vec3 } from 'three/tsl';
import { createRandom } from '../random.ts';

export interface GroundColors {
  readonly grassColor: string;
  readonly earthColor: string;
  readonly rockColor: string;
}

const NOISE_SIZE = 256;

/** Bruit répétable, lu à plusieurs échelles : aucun fichier à télécharger. */
function createNoiseTexture(anisotropy: number): DataTexture {
  const data = new Uint8Array(NOISE_SIZE * NOISE_SIZE * 4);
  const random = createRandom(11);
  const layers = [8, 16, 32, 64, 128].map((cells) => ({
    cells,
    values: Float32Array.from({ length: cells * cells }, random),
  }));
  const { lerp, smoothstep: ease } = MathUtils;
  for (let y = 0; y < NOISE_SIZE; y += 1) {
    for (let x = 0; x < NOISE_SIZE; x += 1) {
      let [sum, weight] = [0, 0];
      layers.forEach(({ cells, values }, octave) => {
        const [u, v] = [(x / NOISE_SIZE) * cells, (y / NOISE_SIZE) * cells];
        const [iu, iv] = [Math.floor(u), Math.floor(v)];
        const [fu, fv] = [ease(u - iu, 0, 1), ease(v - iv, 0, 1)];
        const at = (a: number, b: number) => values[((iv + b) % cells) * cells + ((iu + a) % cells)]!;
        const share = 0.6 ** octave;
        sum += share * lerp(lerp(at(0, 0), at(1, 0), fu), lerp(at(0, 1), at(1, 1), fu), fv);
        weight += share;
      });
      const value = Math.round((sum / weight) * 255);
      data.set([value, value, value, 255], (y * NOISE_SIZE + x) * 4);
    }
  }
  const map = new DataTexture(data, NOISE_SIZE, NOISE_SIZE);
  map.wrapS = map.wrapT = RepeatWrapping;
  map.magFilter = LinearFilter;
  map.minFilter = LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.anisotropy = anisotropy;
  map.needsUpdate = true;
  return map;
}

/**
 * Herbe, terre et roche mélangées selon les attributs `cover` et `pathOffset` du relief.
 * `detailed` ajoute le micro-relief que révèle un soleil rasant.
 */
export function createGroundMaterial(detailed: boolean, hasPath: boolean) {
  const colors = { grassColor: uniform(new Color()), earthColor: uniform(new Color()), rockColor: uniform(new Color()) };
  const grain = createNoiseTexture(detailed ? 8 : 1);
  const place = positionWorld.xz;
  const broad = texture(grain, place.mul(0.011)).r;
  const medium = texture(grain, place.mul(0.083)).r;
  const fine = texture(grain, place.mul(0.61)).r;
  // Strates de la roche : lues à la verticale, sinon elles s'étirent dans la pente.
  const strata = texture(grain, positionWorld.xy.mul(0.05).add(positionWorld.zy.mul(0.05))).r;

  // Le bruit déchire la frontière entre deux sols : pas de fondu flou de la taille d'une maille.
  const cover = attribute<'vec2'>('cover', 'vec2');
  const ragged = medium.mul(0.6).add(fine.mul(0.4)).sub(0.5);
  const edge = (amount: typeof broad) => smoothstep(0.3, 0.7, amount.add(ragged.mul(1.1)));
  const rock = edge(cover.x).mul(smoothstep(0.02, 0.15, cover.x));
  const earth = edge(cover.y).mul(smoothstep(0.02, 0.15, cover.y));

  let ruts = float(0) as unknown as typeof broad;
  if (hasPath) {
    const offset = attribute<'float'>('pathOffset', 'float').abs();
    const rut = (at: number) => smoothstep(0.55, 0.1, offset.add(broad.sub(0.5).mul(0.9)).sub(at).abs());
    ruts = rut(0.85).max(rut(2.3).mul(0.6)) as unknown as typeof broad;
  }

  const patches = smoothstep(0.3, 0.7, broad.mul(0.6).add(medium.mul(0.4)));
  const grassTone = mix(vec3(0.72, 0.8, 0.7), vec3(1.12, 1.06, 1), patches).mul(colors.grassColor);
  const earthTone = colors.earthColor.mul(mix(float(0.82), float(1.15), medium)).mul(mix(float(1), float(0.68), ruts));
  const rockTone = colors.rockColor.mul(mix(float(0.7), float(1.2), strata));

  const material = new MeshStandardNodeMaterial({ roughness: 0.95 });
  material.colorNode = mix(mix(grassTone, earthTone, earth), rockTone, rock).mul(fine.mul(0.35).add(0.82));
  if (detailed) {
    const relief = fine.mul(0.035).add(medium.mul(0.16)).add(strata.mul(rock).mul(0.3)).sub(ruts.mul(0.05));
    material.normalNode = bumpMap(relief, float(1));
  }
  return {
    material,
    tune(next: GroundColors) {
      for (const name of ['grassColor', 'earthColor', 'rockColor'] as const) colors[name].value.set(next[name]);
    },
    dispose() {
      material.dispose();
      grain.dispose();
    },
  };
}
