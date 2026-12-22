/** Outils partagés par les scripts qui fabriquent les assets de démonstration. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { Document, NodeIO } from '@gltf-transform/core';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

/** Encode des pixels RVB en PNG. `pixel(u, v)` retourne trois octets ; v = 0 en haut. */
export function png(size, pixel) {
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

/** Document glTF vide, avec de quoi y ajouter textures et maillages. */
export function createAssetDocument(sceneName) {
  const document = new Document();
  document.getRoot().getAsset().generator = 'Sadcorp make-demo-asset';
  const buffer = document.createBuffer();
  const scene = document.createScene(sceneName);
  document.getRoot().setDefaultScene(scene);

  const toAccessor = (type, array) => document.createAccessor().setType(type).setArray(array).setBuffer(buffer);
  return {
    document,
    scene,
    texture: (name, image) => document.createTexture(name).setMimeType('image/png').setImage(image),
    /** `parts` : liste de géométries par nom de matériau. */
    mesh(name, parts, materials) {
      const mesh = document.createMesh(name);
      for (const [material, geometries] of Object.entries(parts)) {
        if (geometries.length === 0) continue;
        // Certaines géométries de Three.js ne sont pas indexées : on les aligne toutes.
        const geometry = mergeVertices(
          mergeGeometries(geometries.map((item) => (item.index ? item.toNonIndexed() : item))),
        );
        const accessor = (attribute, type) =>
          toAccessor(type, new Float32Array(geometry.getAttribute(attribute).array));
        const Index = geometry.getAttribute('position').count > 65535 ? Uint32Array : Uint16Array;
        mesh.addPrimitive(
          document
            .createPrimitive()
            .setIndices(toAccessor('SCALAR', new Index(geometry.index.array)))
            .setAttribute('POSITION', accessor('position', 'VEC3'))
            .setAttribute('NORMAL', accessor('normal', 'VEC3'))
            .setAttribute('TEXCOORD_0', accessor('uv', 'VEC2'))
            .setMaterial(materials[material]),
        );
      }
      return mesh;
    },
    async write(path) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, await new NodeIO().writeBinary(document));
      console.log(path);
    },
  };
}
