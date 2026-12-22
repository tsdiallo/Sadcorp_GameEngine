/**
 * Génère l'asset de démonstration : une caisse de 1 m, matériaux PBR, deux niveaux de détail.
 * Résultat identique à chaque exécution. Face avant (+Z) : la plaque orange.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, crc32 } from 'node:zlib';
import { Document, NodeIO } from '@gltf-transform/core';
import { BoxGeometry } from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

const OUT = fileURLToPath(new URL('../games/sandbox-demo/public/assets/crate.glb', import.meta.url));
const TEXTURE_SIZE = 256;

/** Encode des pixels RVB en PNG. */
function png(size, pixel) {
  const raw = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      raw.set(pixel(x / size, y / size), y * (size * 3 + 1) + 1 + x * 3);
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Veines du bois, périodiques sur u et v pour un raccord invisible. Valeur dans [0, 1]. */
function grain(u, v) {
  const tau = Math.PI * 2;
  const warp = 0.35 * Math.sin(tau * u) + 0.15 * Math.sin(tau * (3 * u + v));
  const rings = 0.5 + 0.5 * Math.sin(tau * 7 * v + warp * 4);
  const fibers = 0.5 + 0.5 * Math.sin(tau * 41 * v + 2 * Math.sin(tau * 2 * u));
  return 0.7 * rings + 0.3 * fibers;
}

const woodColor = png(TEXTURE_SIZE, (u, v) => {
  const t = grain(u, v);
  return [150 + 46 * t, 104 + 40 * t, 62 + 30 * t].map(Math.round);
});
// glTF : rugosité dans le canal vert, métal dans le bleu.
const woodRoughness = png(TEXTURE_SIZE, (u, v) => [255, Math.round(225 - 55 * grain(u, v)), 0]);

/** Projette les veines dans la longueur de la pièce, à la même échelle sur toute la caisse. */
function mapGrain(geometry, size, center) {
  const { position, normal, uv } = geometry.attributes;
  const byLength = [0, 1, 2].sort((a, b) => size[b] - size[a]);
  for (let i = 0; i < position.count; i += 1) {
    const facing = [0, 1, 2].sort(
      (a, b) => Math.abs(normal.getComponent(i, b)) - Math.abs(normal.getComponent(i, a)),
    )[0];
    const [along, across] = byLength.filter((axis) => axis !== facing);
    // Le décalage évite que deux pièces voisines montrent les mêmes veines.
    const shift = center[0] * 1.7 + center[1] * 2.3 + center[2] * 3.1;
    uv.setXY(i, position.getComponent(i, along) * 0.8 + shift, position.getComponent(i, across) * 1.6 + shift);
  }
  return geometry.translate(...center);
}

const rounded = (size, center) => {
  const radius = Math.min(0.014, Math.min(...size) / 3);
  return mapGrain(new RoundedBoxGeometry(...size, 2, radius), size, center);
};
const plain = (size, center) => mapGrain(new BoxGeometry(...size), size, center);

/** Caisse de 1 m, base en y = 0. */
function crateParts(box) {
  const beam = 0.12;
  const edge = 0.5 - beam / 2;
  const signs = [-1, 1];
  const wood = [];
  const metal = [];

  // Panneaux en retrait, puis cadre.
  wood.push(box([0.9, 0.9, 0.9], [0, 0.5, 0]));
  for (const a of signs) {
    for (const b of signs) {
      wood.push(box([1 - 2 * beam, beam, beam], [0, 0.5 + a * edge, b * edge]));
      wood.push(box([beam, beam, 1 - 2 * beam], [a * edge, 0.5 + b * edge, 0]));
      wood.push(box([beam, 1 - 2 * beam, beam], [a * edge, 0.5, b * edge]));
      for (const c of signs) metal.push(box([beam, beam, beam], [a * edge, 0.5 + b * edge, c * edge]));
    }
  }
  // Détails propres à chaque face, pour distinguer les angles.
  const paint = [box([0.46, 0.26, 0.05], [0, 0.5, 0.465])]; // avant : plaque
  for (const y of [0.36, 0.64]) wood.push(box([0.76, 0.1, 0.05], [0, y, -0.465])); // dos : traverses
  metal.push(box([0.05, 0.08, 0.4], [0.465, 0.6, 0])); // côté gauche : poignée
  wood.push(box([0.05, 0.76, 0.14], [-0.465, 0.5, 0])); // côté droit : montant
  wood.push(box([0.14, 0.05, 0.76], [0, 0.965, 0])); // dessus : traverse
  return { wood, metal, paint };
}

const document = new Document();
document.getRoot().getAsset().generator = 'Sadcorp make-demo-asset';
const buffer = document.createBuffer();
const texture = (name, image) => document.createTexture(name).setMimeType('image/png').setImage(image);

const materials = {
  wood: document
    .createMaterial('Bois')
    .setBaseColorTexture(texture('Bois_couleur', woodColor))
    .setMetallicRoughnessTexture(texture('Bois_rugosite', woodRoughness))
    .setMetallicFactor(0),
  metal: document
    .createMaterial('Acier')
    .setBaseColorFactor([0.42, 0.45, 0.5, 1])
    .setMetallicFactor(1)
    .setRoughnessFactor(0.38),
  paint: document
    .createMaterial('Peinture orange')
    .setBaseColorFactor([0.9, 0.24, 0.03, 1])
    .setMetallicFactor(0)
    .setRoughnessFactor(0.45),
};

function meshFrom(name, parts) {
  const mesh = document.createMesh(name);
  for (const [material, geometries] of Object.entries(parts)) {
    // RoundedBoxGeometry n'est pas indexée : on aligne les deux types de boîtes.
    const geometry = mergeVertices(
      mergeGeometries(geometries.map((item) => (item.index ? item.toNonIndexed() : item))),
    );
    const toAccessor = (type, array) =>
      document.createAccessor().setType(type).setArray(array).setBuffer(buffer);
    const accessor = (attribute, type) =>
      toAccessor(type, new Float32Array(geometry.getAttribute(attribute).array));
    mesh.addPrimitive(
      document
        .createPrimitive()
        .setIndices(toAccessor('SCALAR', new Uint16Array(geometry.index.array)))
        .setAttribute('POSITION', accessor('position', 'VEC3'))
        .setAttribute('NORMAL', accessor('normal', 'VEC3'))
        .setAttribute('TEXCOORD_0', accessor('uv', 'VEC2'))
        .setMaterial(materials[material]),
    );
  }
  return mesh;
}

const scene = document.createScene('Caisse');
document.getRoot().setDefaultScene(scene);
for (const [level, box] of [rounded, plain].entries()) {
  const name = `Caisse_LOD${level}`;
  scene.addChild(document.createNode(name).setMesh(meshFrom(name, crateParts(box))));
}

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, await new NodeIO().writeBinary(document));
console.log(OUT);
