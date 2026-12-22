import {
  Color,
  DataUtils,
  FloatType,
  MeshBasicNodeMaterial,
  QuadMesh,
  RenderTarget,
  Vector3,
  type DirectionalLight,
  type Light,
  type Node,
  type Scene,
  type WebGPURenderer,
} from 'three/webgpu';
import { float, pmremTexture, screenUV, vec3, vec4 } from 'three/tsl';

type Rgb = readonly [number, number, number];

/** Lumière d'une scène, au format lu par `tools/bake_cycles.py`. Couleurs linéaires. */
export interface CapturedLight {
  readonly version: 1;
  readonly sun: { readonly direction: Rgb; readonly color: Rgb; readonly intensity: number } | null;
  /** Panorama équirectangulaire RVB en demi-flottants, base64, première ligne au nadir. */
  readonly sky: { readonly width: number; readonly height: number; readonly data: string };
}

const WIDTH = 96;
const HEIGHT = 48;

const round = (value: number) => Math.round(value * 1e5) / 1e5;

/** Relève le soleil et le ciel tels que le moteur les affiche, pour qu'un bake reçoive la même lumière. */
export async function captureLight(renderer: WebGPURenderer, scene: Scene): Promise<CapturedLight> {
  const { environment } = scene;
  if (!environment) throw new Error("La scène n'a pas d'environnement à relever.");

  const longitude = screenUV.x.sub(0.5).mul(2 * Math.PI);
  const latitude = screenUV.y.sub(0.5).mul(Math.PI);
  const direction = vec3(latitude.cos().mul(longitude.cos()), latitude.sin(), latitude.cos().mul(longitude.sin()));
  const material = new MeshBasicNodeMaterial();
  material.fragmentNode = vec4(pmremTexture(environment, direction as unknown as Node<'vec3'>, float(0)) as unknown as Node<'vec3'>, 1);
  const target = new RenderTarget(WIDTH, HEIGHT, { type: FloatType, depthBuffer: false });
  const previous = renderer.getRenderTarget();
  let pixels: Float32Array;
  try {
    renderer.setRenderTarget(target);
    new QuadMesh(material).render(renderer);
    renderer.setRenderTarget(previous);
    pixels = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, WIDTH, HEIGHT)) as Float32Array;
  } finally {
    target.dispose();
    material.dispose();
  }

  const values = new Uint16Array(WIDTH * HEIGHT * 3);
  for (let i = 0; i < WIDTH * HEIGHT; i += 1) {
    for (let c = 0; c < 3; c += 1) values[i * 3 + c] = DataUtils.toHalfFloat(pixels[i * 4 + c]! * scene.environmentIntensity);
  }
  let binary = '';
  for (const byte of new Uint8Array(values.buffer)) binary += String.fromCharCode(byte);

  let sun: CapturedLight['sun'] = null;
  scene.updateMatrixWorld();
  scene.traverseVisible((object) => {
    const light = object as Light & Partial<DirectionalLight> & { isSunLight?: boolean };
    if (sun || light.intensity === 0 || !(light.isDirectionalLight || light.isSunLight)) return;
    const towards = light.getWorldPosition(new Vector3());
    if (light.target) towards.sub(light.target.getWorldPosition(new Vector3()));
    const { x, y, z } = towards.normalize();
    const { r, g, b } = new Color().copy(light.color);
    sun = { direction: [round(x), round(y), round(z)], color: [round(r), round(g), round(b)], intensity: light.intensity };
  });
  return { version: 1, sun, sky: { width: WIDTH, height: HEIGHT, data: btoa(binary) } };
}
