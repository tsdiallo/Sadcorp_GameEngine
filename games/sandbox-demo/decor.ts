import { createTerrainGeometry, splitTerrain, THREE, TSL, type GameContext, type Physics, type PhysicsBody } from '@engine';
import { createRandom, groundAt, noise, TERRAIN, TRACK_HALF_WIDTH, trackOffset, trackPoint } from './track.ts';

const UP = new THREE.Vector3(0, 1, 0);
const NOISE_SIZE = 256;
const SUN_GAP = 1.05; // rad : direction du soleil dans config.json, laissée dégagée

/** Bruit répétable, lu à plusieurs échelles par le sable : aucun fichier à télécharger. */
function createNoiseTexture(anisotropy: number): THREE.DataTexture {
  const data = new Uint8Array(NOISE_SIZE * NOISE_SIZE * 4);
  const random = createRandom(11);
  const layers = [8, 16, 32, 64, 128].map((cells) => ({
    cells,
    values: Float32Array.from({ length: cells * cells }, random),
  }));
  for (let y = 0; y < NOISE_SIZE; y += 1) {
    for (let x = 0; x < NOISE_SIZE; x += 1) {
      let [sum, weight] = [0, 0];
      layers.forEach(({ cells, values }, octave) => {
        const [u, v] = [(x / NOISE_SIZE) * cells, (y / NOISE_SIZE) * cells];
        const [iu, iv] = [Math.floor(u), Math.floor(v)];
        const [fu, fv] = [THREE.MathUtils.smoothstep(u - iu, 0, 1), THREE.MathUtils.smoothstep(v - iv, 0, 1)];
        const at = (a: number, b: number) => values[((iv + b) % cells) * cells + ((iu + a) % cells)]!;
        const { lerp } = THREE.MathUtils;
        const share = 0.6 ** octave;
        sum += share * lerp(lerp(at(0, 0), at(1, 0), fu), lerp(at(0, 1), at(1, 1), fu), fv);
        weight += share;
      });
      const value = Math.round((sum / weight) * 255);
      data.set([value, value, value, 255], (y * NOISE_SIZE + x) * 4);
    }
  }
  const texture = new THREE.DataTexture(data, NOISE_SIZE, NOISE_SIZE);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = anisotropy;
  texture.needsUpdate = true;
  return texture;
}

/** Sable et piste de terre, mélangés selon la distance à l'axe de la piste. */
function createGround(detailed: boolean): THREE.Group {
  const geometry = createTerrainGeometry(TERRAIN);
  const { position } = geometry.attributes as { position: THREE.BufferAttribute };
  const offsets = Float32Array.from({ length: position.count }, (_, i) =>
    THREE.MathUtils.clamp(trackOffset(position.getX(i), position.getZ(i)), -12, 12),
  );
  geometry.setAttribute('trackOffset', new THREE.BufferAttribute(offsets, 1));

  const { attribute, bumpMap, color, float, mix, positionWorld, smoothstep, texture } = TSL;
  const grain = createNoiseTexture(detailed ? 8 : 1);
  const place = positionWorld.xz;
  const broad = texture(grain, place.mul(0.011)).r;
  const medium = texture(grain, place.mul(0.083)).r;
  const fine = texture(grain, place.mul(0.61)).r;

  const offset = attribute<'float'>('trackOffset', 'float').abs();
  const onTrack = smoothstep(TRACK_HALF_WIDTH + 0.9, TRACK_HALF_WIDTH - 0.5, offset.add(medium.sub(0.5).mul(2.6)));
  const rut = (at: number) => smoothstep(0.55, 0.1, offset.add(broad.sub(0.5).mul(0.9)).sub(at).abs());
  const ruts = rut(0.85).max(rut(2.3).mul(0.6)).mul(onTrack);

  const sand = mix(color('#b98352'), color('#dcae78'), smoothstep(0.3, 0.7, broad.mul(0.6).add(medium.mul(0.4))));
  const earth = mix(color('#8d5f3d'), color('#a87650'), medium);
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.95 });
  material.colorNode = mix(sand, earth, onTrack)
    .mul(mix(float(1), float(0.68), ruts))
    .mul(fine.mul(0.35).add(0.82));
  if (detailed) {
    // Le soleil rasant révèle ce relief ; inutile de payer ce calcul au palier `low`.
    const relief = fine.mul(0.035).add(medium.mul(0.16)).sub(ruts.mul(0.05));
    material.normalNode = bumpMap(relief, float(1));
  }
  const ground = new THREE.Group();
  for (const tile of splitTerrain(geometry, 9)) {
    const mesh = new THREE.Mesh(tile, material);
    mesh.receiveShadow = true;
    mesh.castShadow = detailed;
    ground.add(mesh);
  }
  return ground;
}

/** Rocher : sphère creusée par du bruit, facettes franches. */
function createRock(seed: number, detail: number): THREE.BufferGeometry {
  const geometry = new THREE.IcosahedronGeometry(1, detail);
  const { position } = geometry.attributes as { position: THREE.BufferAttribute };
  const point = new THREE.Vector3();
  for (let i = 0; i < position.count; i += 1) {
    point.fromBufferAttribute(position, i);
    const bump = noise(point.x * 1.7 + seed * 7, point.y * 1.7 + point.z * 1.3 + seed * 3);
    point.multiplyScalar(0.72 + 0.5 * bump);
    point.y = Math.max(point.y * 0.8, -0.35);
    position.setXYZ(i, point.x, point.y, point.z);
  }
  geometry.computeVertexNormals();
  return geometry;
}

/** Butte de désert : talus en pente, puis falaise à étages et sommet plat. */
function createMesa(seed: number): THREE.BufferGeometry {
  const PROFILE = [
    [1.25, -0.15], [0.98, 0.1], [0.74, 0.3], [0.62, 0.4], [0.6, 0.58], [0.55, 0.6], [0.53, 0.82], [0.47, 0.85], [0.45, 0.99], [0.4, 1],
  ] as const;
  const SIDES = 40;
  const positions: number[] = [];
  const point = (ring: number, side: number) => {
    const angle = ((side % SIDES) / SIDES) * Math.PI * 2;
    const [radius, height] = PROFILE[ring]!;
    // Ravines verticales : le même creux se répète sur toute la hauteur de la falaise.
    const gully = noise(Math.cos(angle) * 3.2 + seed * 9, Math.sin(angle) * 3.2 + seed * 5);
    const broad = noise(Math.cos(angle) + seed * 4, Math.sin(angle) + seed * 2);
    const reach = radius * (0.62 + 0.42 * gully + 0.34 * broad);
    return [Math.sin(angle) * reach, height, Math.cos(angle) * reach] as const;
  };
  for (let ring = 0; ring < PROFILE.length - 1; ring += 1) {
    for (let side = 0; side < SIDES; side += 1) {
      const [a, b, c, d] = [point(ring, side), point(ring, side + 1), point(ring + 1, side + 1), point(ring + 1, side)];
      positions.push(...a, ...b, ...c, ...a, ...c, ...d);
    }
  }
  for (let side = 0; side < SIDES; side += 1) {
    positions.push(...point(PROFILE.length - 1, side), ...point(PROFILE.length - 1, side + 1), 0, 1.01, 0);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  return geometry;
}

interface Placement {
  readonly x: number;
  readonly z: number;
  readonly turn: number;
  readonly scale: THREE.Vector3;
  readonly sink: number;
}

function createInstances(geometry: THREE.BufferGeometry, material: THREE.Material, places: readonly Placement[]) {
  const mesh = new THREE.InstancedMesh(geometry, material, places.length);
  const tint = new THREE.Color();
  places.forEach(({ x, z, turn, scale, sink }, i) => {
    const rotation = new THREE.Quaternion().setFromAxisAngle(UP, turn);
    mesh.setMatrixAt(i, new THREE.Matrix4().compose(new THREE.Vector3(x, groundAt(x, z) - sink, z), rotation, scale));
    mesh.setColorAt(i, tint.setScalar(0.8 + 0.35 * noise(x * 3, z * 3)));
  });
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}

/** Touffe d'herbe sèche : quelques lames croisées. */
function createTuft(): THREE.BufferGeometry {
  const random = createRandom(5);
  const positions: number[] = [];
  const normals: number[] = [];
  for (let i = 0; i < 16; i += 1) {
    const angle = random() * Math.PI * 2;
    const lean = 0.12 + random() * 0.4;
    const height = 0.4 + random() * 0.45;
    const [dx, dz] = [Math.sin(angle), Math.cos(angle)];
    const width = 0.018;
    positions.push(-dz * width, 0, dx * width, dz * width, 0, -dx * width, dx * lean, height, dz * lean);
    // Normales vers le haut : la touffe prend la lumière d'un bloc, sans scintiller.
    for (let k = 0; k < 3; k += 1) normals.push(dx * 0.4, 0.9, dz * 0.4);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  return geometry;
}

/** Toile imprimée, dessinée au lancement. */
function createBanner(text: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [1024, 128];
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#f2f0ea';
  context.fillRect(0, 0, 1024, 128);
  context.fillStyle = '#16181d';
  for (const start of [0, 864]) {
    for (let i = 0; i < 20; i += 1) {
      const [column, row] = [i % 5, Math.floor(i / 5)];
      if ((column + row) % 2 === 0) context.fillRect(start + column * 32, row * 32, 32, 32);
    }
  }
  context.fillStyle = '#ff6a13';
  context.fillRect(176, 0, 672, 128);
  context.fillStyle = '#fff';
  context.font = '800 86px system-ui, sans-serif';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(text, 512, 70, 632); // Jamais sur les damiers, quelle que soit la police.
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

export interface Decor {
  /** Balises que la voiture peut renverser. */
  readonly posts: readonly PhysicsBody[];
  reset(): void;
}

/** Décor modulaire : chaque élément est posé sur la piste par sa position le long du tracé. */
export function createDecor({ scene, quality }: GameContext, physics: Physics): Decor {
  const detailed = quality.tier !== 'low';
  scene.add(createGround(detailed));
  physics.addTerrain({ ...TERRAIN, friction: 1 });

  const random = createRandom(2026);
  const between = (min: number, max: number) => min + (max - min) * random();
  /** Tire une position à bonne distance de la piste. */
  const scatter = (count: number, reach: number, near: number, far: number) => {
    const places: { x: number; z: number }[] = [];
    while (places.length < count) {
      const [x, z] = [between(-reach, reach), between(-reach, reach)];
      const offset = Math.abs(trackOffset(x, z));
      if (offset > near && offset < far) places.push({ x, z });
    }
    return places;
  };

  const stone = new THREE.MeshStandardMaterial({ color: '#a06a48', roughness: 0.95, flatShading: true });
  const rockShapes = [1, 2, 3].map((seed) => createRock(seed, 2));
  const pebbleShape = createRock(4, 1);
  const boulders = scatter(48, 125, 9, 60).map(({ x, z }): Placement => {
    const size = 0.8 + 2.4 * random() ** 2;
    const scale = new THREE.Vector3(size * between(0.9, 1.4), size * between(0.7, 1.2), size);
    return { x, z, turn: random() * 6.28, scale, sink: size * 0.12 };
  });
  rockShapes.forEach((shape, i) => {
    scene.add(createInstances(shape, stone, boulders.filter((_, k) => k % rockShapes.length === i)));
  });
  for (const { x, z, turn, scale, sink } of boulders) {
    const size = scale.clone().multiply({ x: 1.6, y: 1.35, z: 1.6 });
    const y = groundAt(x, z) - sink;
    physics.add({
      type: 'fixed',
      position: { x, y, z },
      rotation: new THREE.Quaternion().setFromAxisAngle(UP, turn),
      collider: { shape: 'box', center: { x: 0, y: size.y * 0.2, z: 0 }, size },
    });
  }
  const pebbles = scatter(detailed ? 420 : 160, 120, 4.6, 26).map(({ x, z }): Placement => {
    const size = 0.07 + 0.24 * random() ** 3;
    return { x, z, turn: random() * 6.28, scale: new THREE.Vector3(size * 1.3, size, size), sink: size * 0.1 };
  });
  scene.add(createInstances(pebbleShape, stone, pebbles));

  // Buttes lointaines : elles donnent l'échelle et découpent l'horizon.
  // Aucune du côté du soleil : à cette hauteur, son ombre couvrirait la piste.
  const buttes = Array.from({ length: 10 }, (_, i): Placement => {
    const angle = SUN_GAP + 0.6 + (i / 9) * (Math.PI * 2 - 1.2) + between(-0.12, 0.12);
    const distance = between(150, 182);
    const height = between(16, 34);
    const scale = new THREE.Vector3(between(20, 42), height, between(18, 34));
    return { x: Math.sin(angle) * distance, z: Math.cos(angle) * distance, turn: random() * 6.28, scale, sink: 3 };
  });
  [1, 2].forEach((seed) => scene.add(createInstances(createMesa(seed), stone, buttes.filter((_, i) => i % 2 === seed - 1))));

  const straw = new THREE.MeshStandardMaterial({ color: '#c2a25e', roughness: 1, side: THREE.DoubleSide });
  const tufts = scatter(detailed ? 700 : 220, 110, 5, 22).map(({ x, z }): Placement => {
    const size = between(0.6, 1.5);
    return { x, z, turn: random() * 6.28, scale: new THREE.Vector3(size, size, size), sink: 0.03 };
  });
  const grass = createInstances(createTuft(), straw, tufts);
  grass.castShadow = detailed;
  scene.add(grass);

  // Balises : blanches à tête orange, à l'extérieur des virages et le long des lignes droites.
  const white = new THREE.MeshStandardMaterial({ color: '#f1efe9', roughness: 0.6 });
  const orange = new THREE.MeshStandardMaterial({ color: '#ff5a0a', roughness: 0.5 });
  const poleShape = new THREE.BoxGeometry(0.13, 0.75, 0.13).translate(0, 0.375, 0);
  const headShape = new THREE.BoxGeometry(0.135, 0.3, 0.135).translate(0, 0.9, 0);
  const postHomes: { position: THREE.Vector3; rotation: THREE.Quaternion }[] = [];
  const posts = Array.from({ length: 44 }, (_, i) => {
    const { x, z, heading } = trackPoint((Math.floor(i / 2) + 0.5) / 22, (i % 2 ? 1 : -1) * (TRACK_HALF_WIDTH + 1.1));
    const post = new THREE.Group();
    for (const [shape, material] of [[poleShape, white], [headShape, orange]] as const) {
      const mesh = new THREE.Mesh(shape, material);
      mesh.castShadow = mesh.receiveShadow = true;
      post.add(mesh);
    }
    post.position.set(x, groundAt(x, z) + 0.01, z);
    post.quaternion.setFromAxisAngle(UP, heading);
    scene.add(post);
    postHomes.push({ position: post.position.clone(), rotation: post.quaternion.clone() });
    return physics.add({
      type: 'dynamic',
      object: post,
      mass: 6,
      centerOfMass: { x: 0, y: 0.08, z: 0 }, // Pied lesté : la balise tient sur une pente.
      collider: { shape: 'box', center: { x: 0, y: 0.525, z: 0 }, size: { x: 0.3, y: 1.05, z: 0.3 } },
    });
  });

  /** Pose un bloc fixe, visible et solide, dans le repère d'un groupe orienté. */
  const block = (group: THREE.Group, size: THREE.Vector3, at: THREE.Vector3, material: THREE.Material, tilt = 0) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(size.x, size.y, size.z), material);
    mesh.position.copy(at);
    mesh.rotation.x = tilt;
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
    mesh.updateWorldMatrix(true, false);
    const position = mesh.getWorldPosition(new THREE.Vector3());
    const rotation = mesh.getWorldQuaternion(new THREE.Quaternion());
    physics.add({ type: 'fixed', position, rotation, friction: 1, collider: { shape: 'box', center: { x: 0, y: 0, z: 0 }, size } });
  };
  const station = (at: number, side = 0) => {
    const { x, z, heading } = trackPoint(at, side);
    const group = new THREE.Group();
    group.position.set(x, groundAt(x, z), z);
    group.rotation.y = heading;
    scene.add(group);
    return group;
  };

  // Portique de départ.
  const steel = new THREE.MeshStandardMaterial({ color: '#2b3038', roughness: 0.5, metalness: 0.6 });
  const arch = station(0.075);
  const half = TRACK_HALF_WIDTH + 1.3;
  for (const side of [-1, 1]) {
    block(arch, new THREE.Vector3(0.45, 6, 0.45), new THREE.Vector3(side * half, 2.8, 0), steel);
    block(arch, new THREE.Vector3(1.1, 0.7, 1.4), new THREE.Vector3(side * half, 0.2, 0), orange);
  }
  const cloth = new THREE.MeshStandardMaterial({ map: createBanner('SADCORP RALLY'), roughness: 0.8 });
  const beam = new THREE.Mesh(new THREE.BoxGeometry(half * 2 + 0.45, 1.25, 0.3), [steel, steel, steel, steel, cloth, cloth]);
  beam.position.y = 5.2;
  beam.castShadow = beam.receiveShadow = true;
  arch.add(beam);

  // Tremplin : décalé sur un bord, on peut l'éviter.
  const plank = new THREE.MeshStandardMaterial({ color: '#8a6238', roughness: 0.85 });
  const ramp = station(0.63, 1.7);
  block(ramp, new THREE.Vector3(3.2, 0.24, 7), new THREE.Vector3(0, 0.62, 0), plank, -0.21);
  for (const z of [0.6, 3]) {
    block(ramp, new THREE.Vector3(2.9, z * 0.3 + 0.4, 0.2), new THREE.Vector3(0, z * 0.13 + 0.15, z), steel);
  }

  return {
    posts,
    reset() {
      posts.forEach((post, i) => post.teleport(postHomes[i]!.position, postHomes[i]!.rotation));
    },
  };
}
