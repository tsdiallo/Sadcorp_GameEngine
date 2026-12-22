import type { MeshPhysicalNodeMaterial, MeshStandardNodeMaterial, Node, NodeBuilder } from 'three/webgpu';
import { diffuseColor, dot, luminance, normalView, positionViewDirection, property, vec3 } from 'three/tsl';
import { SunLight } from 'three/addons/lights/SunLight.js';
import { SunLightNode } from 'three/addons/lights/SunLightNode.js';

/** Lumière que le soleil apporte au pixel en cours, ombres portées comprises. Nulle sans soleil. */
export const sunRadiance = property('float', 'sunRadiance') as unknown as Node<'float'> & { assign(value: Node<'float'>): void };

type LitMaterial = (MeshStandardNodeMaterial | MeshPhysicalNodeMaterial) & { translucency?: Node<'float'> };

/** Matière fine éclairée par derrière : feuille, herbe, toile. De 0 (opaque) à 1. */
export function setTranslucency(material: MeshStandardNodeMaterial, amount: Node<'float'>): void {
  (material as LitMaterial).translucency = amount;
}

/**
 * Soleil qui mémorise sa part dans chaque pixel. Le post-traitement s'en sert pour n'éteindre que lui
 * dans les ombres de contact, et n'assombrir que l'ambiance dans les creux.
 */
class SceneSunNode extends SunLightNode {
  static get type() {
    return 'SceneSunNode';
  }

  override setupDirect(builder?: NodeBuilder) {
    const data = super.setupDirect() as { lightDirection: Node<'vec3'>; lightColor: Node<'vec3'> };
    const facing = dot(normalView, data.lightDirection).saturate();
    let received: Node<'float'> = facing;
    const { translucency } = ((builder as unknown as { material?: LitMaterial })?.material ?? {}) as LitMaterial;
    if (translucency) {
      // Lumière qui traverse la feuille : diffuse à l'opposé du soleil, plus vive quand on regarde vers lui.
      const through = dot(normalView, data.lightDirection).negate().mul(0.5).add(0.5).saturate();
      const glow = dot(positionViewDirection, data.lightDirection).negate().saturate().pow(6).mul(1.6).add(0.55);
      const passed = through.mul(glow).mul(translucency).toVar();
      const { reflectedLight } = (builder as unknown as { context: { reflectedLight: { directDiffuse: ReturnType<typeof vec3> } } }).context;
      (reflectedLight.directDiffuse as unknown as { addAssign(value: unknown): void }).addAssign(
        data.lightColor.mul(diffuseColor.rgb).mul(passed).div(Math.PI),
      );
      received = facing.add(passed);
    }
    sunRadiance.assign(luminance(data.lightColor).mul(received).div(Math.PI));
    return data;
  }
}

let isRegistered = false;

export function createSun(): SunLight {
  if (!isRegistered) {
    SunLight.registerNode(SceneSunNode as unknown as typeof SunLightNode);
    isRegistered = true;
  }
  return new SunLight();
}
