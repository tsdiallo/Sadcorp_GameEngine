import { Box3, BufferAttribute, BufferGeometry, Sphere, Vector3 } from 'three';

export interface TerrainShape {
  /** Côté du carré, en mètres, centré sur l'origine. */
  readonly size: number;
  /** Nombre de mailles par côté. */
  readonly segments: number;
  readonly height: (x: number, z: number) => number;
}

/** Maillage d'un relief, découpé comme celui de `physics.addTerrain` : les roues touchent ce qu'on voit. */
export function createTerrainGeometry({ size, segments, height }: TerrainShape): BufferGeometry {
  const side = segments + 1;
  const positions = new Float32Array(side * side * 3);
  const uvs = new Float32Array(side * side * 2);
  for (let row = 0; row < side; row += 1) {
    for (let column = 0; column < side; column += 1) {
      const i = row * side + column;
      const [x, z] = [(column / segments - 0.5) * size, (row / segments - 0.5) * size];
      positions.set([x, height(x, z), z], i * 3);
      uvs.set([column / segments, 1 - row / segments], i * 2);
    }
  }
  const indices = new Uint32Array(segments * segments * 6);
  for (let row = 0; row < segments; row += 1) {
    for (let column = 0; column < segments; column += 1) {
      const near = row * side + column;
      const far = near + side;
      // Même diagonale que le heightfield de Rapier : l'autre décalerait le sol visible du sol percuté.
      indices.set([near, far, near + 1, near + 1, far, far + 1], (row * segments + column) * 6);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new BufferAttribute(uvs, 2));
  geometry.setIndex(new BufferAttribute(indices, 1));
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * Découpe un relief en `parts` × `parts` tuiles qui partagent les mêmes sommets. Les tuiles hors champ
 * ne sont pas dessinées, ni à l'écran ni dans les ombres.
 */
export function splitTerrain(terrain: BufferGeometry, parts: number): BufferGeometry[] {
  const { position } = terrain.attributes as { position: BufferAttribute };
  const segments = Math.sqrt(position.count) - 1;
  const source = terrain.index!.array;
  const at = (part: number) => Math.round((part / parts) * segments);
  return Array.from({ length: parts * parts }, (_, i) => {
    const [row, column] = [Math.floor(i / parts), i % parts];
    const [top, bottom, left, right] = [at(row), at(row + 1), at(column), at(column + 1)];
    const indices = new Uint32Array((bottom - top) * (right - left) * 6);
    for (let r = top; r < bottom; r += 1) {
      const start = (r * segments + left) * 6;
      indices.set(source.subarray(start, start + (right - left) * 6), (r - top) * (right - left) * 6);
    }
    const tile = new BufferGeometry();
    for (const [name, attribute] of Object.entries(terrain.attributes)) tile.setAttribute(name, attribute);
    tile.setIndex(new BufferAttribute(indices, 1));
    // Three.js mesurerait tous les sommets partagés : on borne la tuile à ce qu'elle affiche.
    const [box, point] = [new Box3(), new Vector3()];
    for (const index of indices) box.expandByPoint(point.fromBufferAttribute(position, index));
    tile.boundingBox = box;
    tile.boundingSphere = box.getBoundingSphere(new Sphere());
    return tile;
  });
}
