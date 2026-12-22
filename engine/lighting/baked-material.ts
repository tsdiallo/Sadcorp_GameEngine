import { LightingNode, MeshPhysicalNodeMaterial, type Material, type Node, type NodeBuilder } from 'three/webgpu';

/**
 * Lumière d'ambiance lue dans une lightmap. Elle remplace celle du ciel au lieu de s'y ajouter : le bake la
 * contient déjà, ombres comprises. Le soleil direct et les reflets restent calculés en temps réel.
 */
class BakedIrradianceNode extends LightingNode {
  readonly #irradiance: Node<'vec3'>;

  constructor(irradiance: Node<'vec3'>) {
    super();
    this.#irradiance = irradiance;
  }

  override setup(builder: NodeBuilder): undefined {
    const { irradiance } = builder.context as unknown as { irradiance: { assign(value: Node<'vec3'>): void } };
    irradiance.assign(this.#irradiance);
  }
}

/** Copie d'un matériau de `.glb` éclairée par une lightmap. `lightMapNode` : lumière reçue, en valeurs linéaires. */
export class BakedMaterial extends MeshPhysicalNodeMaterial {
  static override get type(): string {
    return 'BakedMaterial';
  }

  static from(source: Material, irradiance: Node<'vec3'>): BakedMaterial {
    const material = new BakedMaterial();
    // Même recopie que Three.js quand il convertit un matériau classique pour WebGPU.
    const { uuid, type, version, ...settings } = source as Material & Record<string, unknown>;
    for (const [key, value] of Object.entries(settings)) {
      if (key.startsWith('_') || key === 'defines') continue;
      (material as unknown as Record<string, unknown>)[key] = value;
    }
    material.lightMapNode = irradiance;
    return material;
  }

  override setupLightMap(builder: NodeBuilder): Node {
    const { lightMapNode } = this;
    if (!lightMapNode) return super.setupLightMap(builder);
    return new BakedIrradianceNode(lightMapNode as Node<'vec3'>) as unknown as Node;
  }
}
