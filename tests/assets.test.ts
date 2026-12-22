import { readFileSync } from 'node:fs';
import { Document, NodeIO } from '@gltf-transform/core';
import { LOD, PerspectiveCamera, type Object3D } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { describe, expect, it } from 'vitest';
import { buildAsset, parseLodName, type AssetOptions } from '../engine/assets/build-asset.ts';
import { createCollider } from '../engine/assets/collider.ts';
import { inspectAsset } from '../tools/inspect-asset.ts';

interface BoxNode {
  name: string;
  min: [number, number, number];
  max: [number, number, number];
  scale?: number;
  triangles?: number;
  material?: boolean;
}

/** Fabrique un .glb : chaque nœud porte un maillage dont l'encombrement est exactement [min, max]. */
async function makeGlb(nodes: BoxNode[], edit?: (document: Document) => void): Promise<Uint8Array> {
  const document = new Document();
  const buffer = document.createBuffer();
  const scene = document.createScene();
  for (const { name, min, max, scale = 1, triangles = 1, material = true } of nodes) {
    const positions = new Float32Array(triangles * 9);
    for (let i = 0; i < triangles; i += 1) {
      positions.set([...min, max[0], max[1], min[2], ...max], i * 9);
    }
    const primitive = document
      .createPrimitive()
      .setAttribute('POSITION', document.createAccessor().setType('VEC3').setArray(positions).setBuffer(buffer));
    if (material) primitive.setMaterial(document.createMaterial());
    scene.addChild(
      document.createNode(name).setMesh(document.createMesh().addPrimitive(primitive)).setScale([scale, scale, scale]),
    );
  }
  edit?.(document);
  return new NodeIO().writeBinary(document);
}

async function build(bytes: Uint8Array, options?: AssetOptions) {
  return buildAsset(await new GLTFLoader().parseAsync(new Uint8Array(bytes).buffer, ''), options);
}

/** Réécrit le JSON d'un .glb, pour produire des fichiers que glTF-Transform refuserait d'écrire. */
function patchJson(bytes: Uint8Array, patch: object): Uint8Array {
  const length = new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true);
  const json = { ...JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + length))), ...patch };
  const text = JSON.stringify(json);
  const encoded = new TextEncoder().encode(text.padEnd(Math.ceil(text.length / 4) * 4));
  const output = new Uint8Array([...bytes.subarray(0, 20), ...encoded, ...bytes.subarray(20 + length)]);
  const view = new DataView(output.buffer);
  view.setUint32(8, output.length, true);
  view.setUint32(12, encoded.length, true);
  return output;
}

const offCenter: BoxNode = { name: 'Objet', min: [10, 5, -4], max: [12, 6, -1] };

describe('buildAsset', () => {
  it('conserve les mètres et pose le centre de la base sur l’origine', async () => {
    const asset = await build(await makeGlb([offCenter]));
    expect(asset.dimensions).toEqual({ x: 2, y: 1, z: 3 });
    const pivot = asset.object.children[0]!;
    expect(pivot.position.toArray()).toEqual([-11, -5, 2.5]);
    expect(asset.sourceBounds.min).toEqual({ x: 10, y: 5, z: -4 });
  });

  it('applique une hauteur cible en gardant les proportions', async () => {
    const asset = await build(await makeGlb([offCenter]), { height: 2 });
    expect(asset.dimensions).toEqual({ x: 4, y: 2, z: 6 });
    expect(asset.object.children[0]!.scale.x).toBe(2);
    expect(asset.collider).toMatchObject({ shape: 'box', center: { x: 0, y: 1, z: 0 } });
  });

  it('refuse une hauteur cible invalide', async () => {
    const glb = await makeGlb([offCenter]);
    await expect(build(glb, { height: 0 })).rejects.toThrow(RangeError);
  });

  it('prend en compte l’échelle des nœuds', async () => {
    const asset = await build(await makeGlb([{ ...offCenter, scale: 0.5 }]));
    expect(asset.dimensions).toEqual({ x: 1, y: 0.5, z: 1.5 });
  });

  it('regroupe les LOD, mesure le plus détaillé et place les distances en mètres finaux', async () => {
    const asset = await build(
      await makeGlb([
        { name: 'Tour_LOD1', min: [-9, 0, -9], max: [9, 9, 9], triangles: 2 },
        { name: 'Tour_LOD0', min: [-1, 0, -1], max: [1, 4, 1], triangles: 8 },
        { name: 'Socle', min: [-1, 0, -1], max: [1, 1, 1], triangles: 3 },
      ]),
      { height: 2 },
    );
    expect(asset.dimensions).toEqual({ x: 1, y: 2, z: 1 });
    expect(asset.lods).toEqual([
      { level: 0, triangles: 11 },
      { level: 1, triangles: 5 },
    ]);
    const found: Object3D[] = [];
    asset.object.traverse((object) => object instanceof LOD && found.push(object));
    expect(found).toHaveLength(1);
    const { levels } = found[0] as LOD;
    expect(levels.map(({ distance }) => distance)).toEqual([0, 20]);
    expect(levels[0]!.object.name).toBe('Tour_LOD0');

    asset.object.updateWorldMatrix(true, true);
    const camera = new PerspectiveCamera();
    const visibleAt = (distance: number) => {
      camera.position.set(0, 1, distance);
      camera.updateMatrixWorld();
      (found[0] as LOD).update(camera);
      return levels.filter(({ object }) => object.visible).map(({ object }) => object.name);
    };
    expect(visibleAt(19)).toEqual(['Tour_LOD0']);
    expect(visibleAt(21)).toEqual(['Tour_LOD1']);
  });
});

describe('parseLodName', () => {
  it.each([
    ['Caisse_LOD0', { base: 'caisse', level: 0 }],
    ['caisse-lod2', { base: 'caisse', level: 2 }],
    ['Caisse_LOD0.001', { base: 'caisse.001', level: 0 }],
    ['LOD1', { base: '', level: 1 }],
    ['Explod1', null],
    ['Caisse', null],
  ])('%s', (name, expected) => expect(parseLodName(name)).toEqual(expected));
});

describe('createCollider', () => {
  it.each([
    ['caisse', { x: 1, y: 1, z: 1 }, false, 'box'],
    ['poteau', { x: 0.3, y: 3, z: 0.3 }, false, 'capsule'],
    ['personnage bras écartés', { x: 1.7, y: 1.8, z: 0.35 }, true, 'capsule'],
    ['quadrupède', { x: 0.6, y: 1.6, z: 2.4 }, true, 'box'],
  ])('%s', (_name, size, hasSkeleton, shape) => {
    expect(createCollider(size, 'auto', hasSkeleton).shape).toBe(shape);
  });

  it('borne la capsule à la hauteur et au plus petit côté', () => {
    expect(createCollider({ x: 1.7, y: 1.8, z: 0.4 }, 'capsule')).toMatchObject({ radius: 0.2, height: 1.8 });
    expect(createCollider({ x: 4, y: 1, z: 4 }, 'capsule')).toMatchObject({ radius: 0.5, height: 1 });
  });
});

describe('inspectAsset', () => {
  const codes = async (bytes: Uint8Array, budget?: { maxTriangles: number; maxBytes: number }) => {
    const { status, alerts } = await inspectAsset('test.glb', bytes, budget);
    return { status, codes: alerts.map(({ code }) => code) };
  };

  it('valide l’asset de démonstration', async () => {
    const bytes = readFileSync(new URL('../games/sandbox-demo/public/assets/crate.glb', import.meta.url));
    expect(await inspectAsset('crate.glb', bytes)).toMatchObject({
      status: 'ok',
      triangles: 8100,
      dimensions: { width: 1, height: 1, depth: 1 },
      materials: { count: 3, pbr: true },
      validation: { errors: 0, warnings: 0 },
      alerts: [],
    });
  });

  it('alerte au-delà des budgets, pas à la limite', async () => {
    const glb = await makeGlb([{ ...offCenter, triangles: 10 }]);
    expect(await codes(glb, { maxTriangles: 10, maxBytes: glb.length })).toEqual({ status: 'ok', codes: [] });
    expect(await codes(glb, { maxTriangles: 9, maxBytes: glb.length - 1 })).toEqual({
      status: 'warning',
      codes: ['file-size', 'triangles'],
    });
  });

  it('alerte sur une unité douteuse et un matériau manquant', async () => {
    const glb = await makeGlb([{ name: 'Perso', min: [0, 0, 0], max: [60, 180, 40], material: false }]);
    expect(await codes(glb)).toEqual({ status: 'warning', codes: ['materials', 'scale'] });
  });

  it.each([
    ['compressé', { extensionsUsed: ['KHR_draco_mesh_compression'] }, 'compressed'],
    ['extension inconnue', { extensionsRequired: ['ACME_truc'] }, 'unsupported-extension'],
    ['image externe', { images: [{ uri: 'bois.png' }] }, 'external-resource'],
    ['sans géométrie', { scenes: [{}] }, 'empty'],
  ])('refuse un fichier %s', async (_name, patch, code) => {
    const { status, codes: found } = await codes(patchJson(await makeGlb([offCenter]), patch));
    expect(status).toBe('error');
    expect(found).toContain(code);
  });

  it('refuse un fichier qui n’est pas un .glb, ou tronqué', async () => {
    expect(await codes(new TextEncoder().encode('bonjour'))).toEqual({ status: 'error', codes: ['not-glb'] });
    const glb = await makeGlb([offCenter]);
    expect(await codes(glb.subarray(0, 60))).toMatchObject({ status: 'error' });
  });
});
