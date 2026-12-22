/**
 * Génère un stand de ravitaillement de 4 m : un intérieur ombragé, où la lumière précalculée se voit bien.
 * Résultat identique à chaque exécution. Face ouverte vers +Z.
 */
import { fileURLToPath } from 'node:url';
import { BoxGeometry, CylinderGeometry } from 'three';
import { createAssetDocument } from './glb-builder.mjs';

const OUT = fileURLToPath(new URL('../tools/samples/shelter.glb', import.meta.url));

const box = (size, center) => new BoxGeometry(...size).translate(...center);
const barrel = (sides, x, z) => new CylinderGeometry(0.29, 0.29, 0.88, sides).translate(x, 0.54, z);

const parts = (sides) => ({
  concrete: [box([4, 0.1, 3], [0, 0.05, 0])],
  plaster: [
    box([4, 2.4, 0.12], [0, 1.3, -1.44]),
    box([0.12, 2.4, 2.88], [1.94, 1.3, 0.06]),
    box([1.5, 0.08, 0.6], [0.9, 1, -1.05]),
    box([0.08, 0.9, 0.55], [0.2, 0.55, -1.05]),
    box([0.08, 0.9, 0.55], [1.6, 0.55, -1.05]),
  ],
  // Mur orange vif : sa teinte doit se refléter sur ce qui l'entoure.
  paint: [box([0.12, 2.4, 2.88], [-1.94, 1.3, 0.06])],
  steel: [box([4.3, 0.1, 3.4], [0, 2.55, 0.1]), barrel(sides, -0.7, -0.85), barrel(sides, -1.35, -0.6)],
});

const { document, scene, mesh, write } = createAssetDocument('Stand');
const material = (name, color, roughness) =>
  document.createMaterial(name).setBaseColorFactor([...color, 1]).setMetallicFactor(0).setRoughnessFactor(roughness);
const materials = {
  concrete: material('Béton', [0.42, 0.4, 0.38], 0.95),
  plaster: material('Enduit', [0.72, 0.68, 0.6], 0.9),
  paint: material('Peinture orange', [0.85, 0.2, 0.03], 0.6),
  steel: material('Tôle peinte', [0.12, 0.26, 0.38], 0.5),
};
for (const [level, sides] of [32, 10].entries()) {
  const name = `Stand_LOD${level}`;
  scene.addChild(document.createNode(name).setMesh(mesh(name, parts(sides), materials)));
}
await write(OUT);
