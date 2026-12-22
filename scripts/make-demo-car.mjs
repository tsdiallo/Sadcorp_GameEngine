/**
 * Génère la voiture de rallye de démonstration : matériaux PBR, livrée peinte, deux niveaux de détail
 * et quatre roues séparées (`Roue_AVG`, `Roue_AVD`, `Roue_ARG`, `Roue_ARD`). Avant vers +Z, gauche vers +X.
 * Résultat identique à chaque exécution.
 */
import { fileURLToPath } from 'node:url';
import {
  BoxGeometry,
  BufferGeometry,
  CylinderGeometry,
  Float32BufferAttribute,
  LatheGeometry,
  SphereGeometry,
  TorusGeometry,
  Vector2,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { createAssetDocument, png } from './glb-builder.mjs';

const OUT = fileURLToPath(new URL('../games/sandbox-demo/public/assets/rally-car.glb', import.meta.url));

const LENGTH = 4.1;
const HALF = LENGTH / 2;
const WHEEL = { radius: 0.34, width: 0.24, x: 0.77, front: 1.27, rear: -1.27 };
const ARCH_RADIUS = 0.415;
const SILL = 0.23;

const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
/** Courbe lisse passant par des points [abscisse, valeur]. */
function curve(points) {
  return (x) => {
    const i = clamp(points.findIndex(([at]) => at > x) - 1, 0, points.length - 2);
    if (x >= points.at(-1)[0]) return points.at(-1)[1];
    const slope = (k) => {
      const [a, b] = [points[Math.max(0, k - 1)], points[Math.min(points.length - 1, k + 1)]];
      return (b[1] - a[1]) / (b[0] - a[0]);
    };
    const [[x0, y0], [x1, y1]] = [points[i], points[i + 1]];
    const h = x1 - x0;
    const t = clamp((x - x0) / h);
    return (
      y0 * (1 + 2 * t) * (1 - t) ** 2 + slope(i) * h * t * (1 - t) ** 2 +
      y1 * t * t * (3 - 2 * t) + slope(i + 1) * h * t * t * (t - 1)
    );
  };
}

// ---------------------------------------------------------------- Livrée

const TEXTURE_SIZE = 1024;
const ATLAS_HEIGHT = 1.5; // m couverts en hauteur par une bande de flanc
const BANDS = { left: 0, right: 1, top: 2 };

/** Trois bandes horizontales : flanc gauche, flanc droit, dessus. */
const atlas = (band, along, across) => [along, (BANDS[band] + clamp(across, 0.004, 0.996)) / 3];

const hash = (x, y) => {
  const value = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return value - Math.floor(value);
};
function noise(x, y) {
  const [ix, iy] = [Math.floor(x), Math.floor(y)];
  const [fx, fy] = [smooth(0, 1, x - ix), smooth(0, 1, y - iy)];
  const mix = (a, b, t) => a + (b - a) * t;
  return mix(mix(hash(ix, iy), hash(ix + 1, iy), fx), mix(hash(ix, iy + 1), hash(ix + 1, iy + 1), fx), fy);
}

const segment = (px, py, [ax, ay], [bx, by]) => {
  const [dx, dy] = [bx - ax, by - ay];
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy));
  return Math.hypot(px - ax - dx * t, py - ay - dy * t);
};
/** Numéro 27, en traits épais. Coordonnées en mètres, centrées, x vers la droite du lecteur. */
const NUMBER = [
  [[-0.16, 0.1], [-0.03, 0.1]], [[-0.03, 0.1], [-0.03, 0.01]], [[-0.03, 0.01], [-0.16, -0.1]], [[-0.16, -0.1], [-0.03, -0.1]],
  [[0.03, 0.1], [0.16, 0.1]], [[0.16, 0.1], [0.08, -0.1]],
];
const onNumber = (x, y, scale) => NUMBER.some(([a, b]) => segment(x / scale, y / scale, a, b) < 0.021);

const BLUE = [16, 72, 168];
const WHITE = [238, 240, 242];
const ORANGE = [255, 106, 19];
const INK = [16, 20, 28];
const DUST = [176, 138, 98];

function sideColor(z, y, reader) {
  const lean = z + (y - 0.6) * 0.9;
  let color = BLUE;
  if (lean < -0.62) color = WHITE;
  if (Math.abs(lean + 0.56) < 0.06) color = ORANGE;
  if (y > 1.0) color = WHITE;
  // Plaque de course sur la portière.
  const [px, py] = [(z - 0.18) * reader, y - 0.66];
  if (Math.abs(px) < 0.25 && Math.abs(py) < 0.165) color = onNumber(px, py, 1.05) ? INK : WHITE;
  // Joints de portière.
  const joint = Math.min(
    Math.abs(z - 0.62) + (y < 0.3 ? 1 : 0),
    Math.abs(z + 0.5) + (y < 0.3 ? 1 : 0),
    z > -0.5 && z < 0.62 ? Math.abs(y - 0.31) : 1,
  );
  if (y < 0.93 && joint < 0.006) color = INK;
  return color;
}
function topColor(z, x) {
  if (z < 0.2 && z > -1.45) {
    // Numéro de toit, lisible depuis l'arrière.
    if (onNumber(-x, z + 0.68, 2.1)) return INK;
    return WHITE;
  }
  const stripe = Math.abs(Math.abs(x) - 0.27);
  if (stripe < 0.13) return WHITE;
  if (stripe < 0.16) return ORANGE;
  return BLUE;
}
/** Poussière : épaisse en bas de caisse et derrière les roues, absente du toit. */
function dustAt(z, y) {
  const splash = Math.max(...[WHEEL.front, WHEEL.rear].map((at) => 1 - smooth(0.3, 0.75, Math.abs(z - at + 0.3))));
  const reach = 0.42 + 0.22 * splash;
  const speckle = 0.65 * noise(z * 14 + 40, y * 14) + 0.35 * noise(z * 55 + 90, y * 55);
  return clamp((1 - smooth(0.2, reach, y)) * (0.55 + 0.7 * speckle)) * 0.85;
}

function paintAt(u, v) {
  const band = Math.min(2, Math.floor(v * 3));
  const across = v * 3 - band;
  const z = u * LENGTH - HALF;
  if (band === BANDS.top) return { color: topColor(z, (across - 0.5) * 2), dust: 0.06 * noise(z * 9, across * 18) };
  const y = across * ATLAS_HEIGHT;
  // Vu de la gauche (+X), l'avant est à gauche du lecteur ; à droite de la voiture, c'est l'inverse.
  return { color: sideColor(z, y, band === BANDS.left ? -1 : 1), dust: dustAt(z, y) };
}
const paintColor = png(TEXTURE_SIZE, (u, v) => {
  const sum = [0, 0, 0];
  const step = 0.5 / TEXTURE_SIZE;
  for (const [du, dv] of [[0, 0], [step, 0], [0, step], [step, step]]) {
    const { color, dust } = paintAt(u + du, v + dv);
    for (let i = 0; i < 3; i += 1) sum[i] += (color[i] * (1 - dust) + DUST[i] * dust) / 4;
  }
  return sum.map(Math.round);
});
// glTF : rugosité dans le canal vert, métal dans le bleu.
const paintRoughness = png(TEXTURE_SIZE, (u, v) => [255, Math.round(66 + 160 * paintAt(u, v).dust), 0]);

// ---------------------------------------------------------------- Géométrie

const cross = (a, b, c) => {
  const [e, f] = [b.map((value, k) => value - a[k]), c.map((value, k) => value - a[k])];
  return [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
};
const area = (a, b, c) => Math.hypot(...cross(a, b, c)) / 2;

/** Assemble des quadrilatères classés par matériau ; `quads` : liste de { material, points }. */
function fromQuads(quads, crease = 0.6) {
  const byMaterial = {};
  for (const { material, points: [a, b, c, d] } of quads) {
    for (const triangle of [[a, b, c], [a, c, d]]) {
      if (area(...triangle) > 1e-9) (byMaterial[material] ??= []).push(...triangle.flat());
    }
  }
  return Object.fromEntries(
    Object.entries(byMaterial).map(([material, positions]) => {
      const raw = new BufferGeometry().setAttribute('position', new Float32BufferAttribute(positions, 3));
      const geometry = toCreasedNormals(raw, crease);
      geometry.setAttribute('uv', new Float32BufferAttribute(new Float32Array((positions.length / 3) * 2), 2));
      return [material, [geometry]];
    }),
  );
}

/** Projette la livrée, face par face, depuis le flanc ou le dessus. */
function mapPaint(geometry) {
  const source = geometry.index ? geometry.toNonIndexed() : geometry;
  const { position, uv } = source.attributes;
  const at = (i) => [position.getX(i), position.getY(i), position.getZ(i)];
  for (let i = 0; i < position.count; i += 3) {
    const [a, b, c] = [at(i), at(i + 1), at(i + 2)];
    const normal = cross(a, b, c);
    const isTop = Math.abs(normal[1]) > Math.abs(normal[0]) * 1.2;
    const isLeft = a[0] + b[0] + c[0] > 0;
    [a, b, c].forEach(([x, y, z], k) => {
      const along = clamp((z + HALF) / LENGTH, 0.002, 0.998);
      uv.setXY(i + k, ...(isTop ? atlas('top', along, x / 2 + 0.5) : atlas(isLeft ? 'left' : 'right', along, y / ATLAS_HEIGHT)));
    });
  }
  return source;
}

const topLine = curve([[-2.05, 0.9], [-1.9, 0.965], [-1.2, 0.965], [0, 0.93], [0.75, 0.915], [1.3, 0.85], [1.75, 0.755], [2.05, 0.66]]);
const halfWidth = curve([[-2.05, 0.74], [-1.7, 0.82], [-1.27, 0.86], [-0.6, 0.815], [0.4, 0.815], [1.27, 0.86], [1.7, 0.8], [2.05, 0.64]]);

function bottomLine(z) {
  for (const at of [WHEEL.front, WHEEL.rear]) {
    const offset = Math.abs(z - at);
    if (offset < ARCH_RADIUS) return Math.max(SILL, WHEEL.radius + Math.sqrt(ARCH_RADIUS ** 2 - offset ** 2));
  }
  return SILL + 0.1 * smooth(1.75, 2.05, Math.abs(z));
}

/** Coque : sections verticales le long de la voiture. Le bas de caisse suit les passages de roue. */
function shell(detail) {
  const sides = Math.round(8 * detail);
  const round = Math.max(2, Math.round(6 * detail));
  const across = Math.max(2, Math.round(6 * detail));
  const stations = [];
  for (const at of [WHEEL.rear, WHEEL.front]) {
    const count = Math.round(24 * detail);
    for (let i = 0; i <= count; i += 1) stations.push(at - Math.cos((i / count) * Math.PI) * (ARCH_RADIUS - 1e-4));
    stations.push(at - ARCH_RADIUS - 1e-4, at + ARCH_RADIUS + 1e-4);
  }
  const gaps = [[-2.05, WHEEL.rear - ARCH_RADIUS], [WHEEL.rear + ARCH_RADIUS, WHEEL.front - ARCH_RADIUS], [WHEEL.front + ARCH_RADIUS, 2.05]];
  for (const [from, to] of gaps) {
    const count = Math.round((to - from) * 14 * detail) + 2;
    for (let i = 0; i <= count; i += 1) stations.push(from + ((to - from) * i) / count);
  }
  const lengths = [...new Set(stations.map((z) => z.toFixed(4)))].map(Number).sort((a, b) => a - b);

  const section = (z) => {
    const top = topLine(z);
    const bottom = bottomLine(z);
    const width = halfWidth(z);
    const shoulder = top - 0.13;
    const bulge = (y) => 0.93 + 0.07 * Math.sin(Math.PI * clamp((y - 0.1) / 0.95));
    const points = [];
    for (let i = 0; i <= sides; i += 1) {
      const y = bottom + ((Math.max(bottom + 0.004, shoulder) - bottom) * i) / sides;
      points.push([width * bulge(y), y]);
    }
    const [edge, base] = points.at(-1);
    for (let i = 1; i <= round; i += 1) {
      const angle = (i / round) * (Math.PI / 2);
      points.push([edge - 0.17 * (1 - Math.cos(angle)), base + (top - base) * Math.sin(angle)]);
    }
    const inner = points.at(-1)[0];
    for (let i = 1; i <= across; i += 1) {
      const t = i / across;
      points.push([inner * (1 - t), top + 0.025 * (1 - (1 - t) ** 2)]);
    }
    return points;
  };
  const rings = lengths.map((z) => section(z).map(([x, y]) => [x, y, z]));
  const mirror = ([x, y, z]) => [-x, y, z];
  const quads = [];
  const both = (material, [a, b, c, d]) => {
    quads.push({ material, points: [a, b, c, d] }, { material, points: [d, c, b, a].map(mirror) });
  };
  for (let i = 0; i < rings.length - 1; i += 1) {
    for (let k = 0; k < rings[i].length - 1; k += 1) {
      const [a, b, c, d] = [rings[i][k], rings[i][k + 1], rings[i + 1][k + 1], rings[i + 1][k]];
      both('paint', [a, b, c, d]);
      // Doublure sombre : on ne voit jamais à travers la tôle par un passage de roue.
      if (k < sides) both('plastic', [d, c, b, a].map(([x, y, z]) => [x - 0.012, y, z]));
    }
  }
  for (const [ring, isFront] of [[rings.at(-1), true], [rings[0], false]]) {
    for (let k = 0; k < ring.length - 1; k += 1) {
      const points = [ring[k], ring[k + 1], mirror(ring[k + 1]), mirror(ring[k])];
      quads.push({ material: 'paint', points: isFront ? points : points.reverse() });
    }
  }
  return fromQuads(quads);
}

/** Rectangle à coins ronds dans [-1, 1]², en points régulièrement espacés. */
function roundedOutline(count) {
  const power = 2 / 5.5;
  const fine = Array.from({ length: 4001 }, (_, i) => {
    const angle = (i / 4000) * Math.PI * 2;
    return [Math.sin(angle), Math.cos(angle)].map((value) => Math.sign(value) * Math.abs(value) ** power);
  });
  const lengths = [0];
  for (let i = 1; i < fine.length; i += 1) {
    lengths.push(lengths[i - 1] + Math.hypot(fine[i][0] - fine[i - 1][0], fine[i][1] - fine[i - 1][1]));
  }
  return Array.from({ length: count }, (_, i) => fine[lengths.findIndex((at) => at >= (i / count) * lengths.at(-1))]);
}

/** Habitacle : anneaux horizontaux du bas des vitres au toit. Les montants sont peints, le reste vitré. */
function cabin(detail) {
  const count = Math.round(24 * detail) * 4;
  const base = 0.9;
  const roof = 1.42;
  const levels = [0, 0.06, 0.14, 0.3, 0.46, 0.62, 0.78, 0.86, 0.92, 0.965, 0.99, 1];
  const outline = roundedOutline(count);
  const ring = (t) => {
    const lean = clamp(t / 0.86);
    const round = t > 0.86 ? 1 - Math.sqrt(1 - ((t - 0.86) / 0.14) ** 2) : 0;
    const front = 0.84 - 0.72 * lean - 0.16 * round;
    const rear = -1.84 + 0.34 * lean + 0.16 * round;
    const width = 0.735 - 0.135 * lean - 0.16 * round;
    return outline.map(([across, along]) => {
      const x = across * width;
      const z = (front + rear) / 2 + (along * (front - rear)) / 2;
      return [x, base + (roof - base) * t + 0.03 * (1 - (x / 0.75) ** 2) * t, z];
    });
  };
  const rings = levels.map(ring);
  const quads = [];
  for (let level = 0; level < levels.length - 1; level += 1) {
    for (let i = 0; i < count; i += 1) {
      const next = (i + 1) % count;
      const points = [rings[level][i], rings[level][next], rings[level + 1][next], rings[level + 1][i]];
      const [across, along] = [0, 1].map((axis) => (outline[i][axis] + outline[next][axis]) / 2);
      const isCorner = Math.abs(across) > 0.86 && Math.abs(along) > 0.9;
      const isPillar = isCorner || (Math.abs(across) > 0.9 && Math.abs(along - 0.02) < 0.045);
      const isGlass = level >= 1 && level < 7 && !isPillar;
      quads.push({ material: isGlass ? 'glass' : 'paint', points });
    }
  }
  const top = rings.at(-1);
  const center = [0, roof + 0.045, (top[0][2] + top[count / 2][2]) / 2];
  for (let i = 0; i < count; i += 1) {
    quads.push({ material: 'paint', points: [top[i], top[(i + 1) % count], center, center] });
  }
  return fromQuads(quads, 0.5);
}

const rounded = (size, position, radius = 0.02) =>
  new RoundedBoxGeometry(...size, 2, Math.min(radius, Math.min(...size) / 2.01)).translate(...position);
const plain = (size, position) => new BoxGeometry(...size).translate(...position);

/** Accessoires. `box` décide du niveau de détail. */
function details(box, isDetailed) {
  const segments = isDetailed ? 28 : 10;
  const parts = { paint: [], plastic: [], accent: [], lamp: [], tail: [], metal: [], rim: [] };
  const sides = [1, -1];

  // Avant : calandre, bouclier, ski de protection.
  parts.plastic.push(box([0.86, 0.13, 0.08], [0, 0.565, 2.03]), box([1.1, 0.12, 0.1], [0, 0.4, 2.02]));
  parts.metal.push(box([0.8, 0.03, 0.34], [0, 0.27, 1.92]));
  parts.plastic.push(box([1.36, 0.05, 0.2], [0, 0.325, 1.99]));
  // Arrière : bouclier, diffuseur, échappement.
  parts.plastic.push(box([1.4, 0.16, 0.12], [0, 0.4, -2.03]), box([1.0, 0.09, 0.1], [0, 0.29, -2.0]));
  parts.metal.push(new CylinderGeometry(0.045, 0.045, 0.16, segments).rotateX(Math.PI / 2).translate(-0.45, 0.31, -2.08));
  // Hayon : bandeau sombre entre les feux, plaque, poignée.
  parts.plastic.push(box([1.0, 0.13, 0.03], [0, 0.79, -2.045]), box([0.5, 0.03, 0.05], [0, 0.69, -2.05]));
  parts.rim.push(box([0.42, 0.1, 0.02], [0, 0.585, -2.055]));
  // Plancher : ferme le dessous et les passages de roue.
  parts.plastic.push(plain([1.02, 0.5, 3.8], [0, 0.48, 0]));

  for (const side of sides) {
    // Phares et feux.
    const lamp = new SphereGeometry(1, segments, Math.ceil(segments / 2)).scale(0.17, 0.085, 0.1);
    parts.lamp.push(lamp.rotateY(side * 0.35).translate(side * 0.53, 0.63, 1.975));
    parts.tail.push(box([0.2, 0.17, 0.06], [side * 0.61, 0.77, -2.035]));
    parts.plastic.push(box([0.24, 0.21, 0.05], [side * 0.61, 0.77, -2.025]));
    // Rétroviseurs.
    parts.paint.push(box([0.17, 0.11, 0.1], [side * 0.88, 1.0, 0.6], 0.04));
    parts.plastic.push(box([0.12, 0.03, 0.04], [side * 0.78, 0.96, 0.6]));
    // Élargisseurs d'ailes, bas de caisse, bavettes.
    for (const at of [WHEEL.front, WHEEL.rear]) {
      parts.plastic.push(
        new TorusGeometry(ARCH_RADIUS + 0.008, 0.028, isDetailed ? 8 : 4, segments, Math.PI)
          .scale(1, 1, 1.7)
          .rotateY(Math.PI / 2)
          .translate(side * 0.845, WHEEL.radius, at),
      );
      parts.accent.push(box([0.26, 0.26, 0.015], [side * 0.77, 0.27, at - 0.46]));
    }
    parts.plastic.push(box([0.07, 0.09, 1.66], [side * 0.785, 0.25, 0]));
    // Supports d'aileron.
    parts.plastic.push(box([0.03, 0.22, 0.2], [side * 0.42, 1.36, -1.72]));
    parts.accent.push(box([0.025, 0.2, 0.36], [side * 0.74, 1.47, -1.82]));
  }
  // Aileron, prise d'air de toit, aérations de capot.
  parts.paint.push(box([1.46, 0.035, 0.3], [0, 1.47, -1.82]));
  parts.paint.push(box([0.3, 0.075, 0.3], [0, 1.475, -0.12], 0.03));
  parts.plastic.push(box([0.24, 0.045, 0.02], [0, 1.478, 0.032]));
  for (const side of sides) parts.plastic.push(box([0.24, 0.02, 0.16], [side * 0.3, 0.9, 1.05]));

  // Rampe de phares longue portée.
  parts.plastic.push(box([1.02, 0.04, 0.05], [0, 0.77, 1.93]));
  for (const x of [-0.39, -0.13, 0.13, 0.39]) {
    parts.plastic.push(new CylinderGeometry(0.108, 0.085, 0.1, segments).rotateX(Math.PI / 2).translate(x, 0.87, 1.93));
    parts.lamp.push(
      new SphereGeometry(0.095, segments, Math.ceil(segments / 2)).scale(1, 1, 0.35).translate(x, 0.87, 1.972),
    );
  }
  if (isDetailed) {
    parts.plastic.push(new CylinderGeometry(0.004, 0.007, 0.42, 6).rotateX(-0.45).translate(0.3, 1.64, -1.28));
    // Barreaux de calandre et attaches de capot.
    for (let i = -4; i <= 4; i += 1) parts.metal.push(box([0.012, 0.1, 0.02], [i * 0.09, 0.565, 2.07]));
    for (const side of sides) parts.metal.push(new CylinderGeometry(0.022, 0.022, 0.02, 16).translate(side * 0.52, 0.825, 1.52));
  }
  return parts;
}

/** Roue centrée sur son moyeu, axe selon X, face extérieure vers +X. */
function wheel(isDetailed) {
  const { radius, width } = WHEEL;
  const segments = isDetailed ? 48 : 16;
  const half = width / 2;
  const profile = [
    [0.225, -half + 0.01], [0.26, -half], [radius - 0.035, -half + 0.005], [radius - 0.008, -half + 0.035],
    [radius - 0.008, half - 0.035], [radius - 0.035, half - 0.005], [0.26, half], [0.225, half - 0.01],
  ];
  const lathe = (points, count = segments) =>
    toCreasedNormals(new LatheGeometry(points.map(([r, y]) => new Vector2(r, y)), count), 0.7).rotateZ(-Math.PI / 2);
  const parts = { tyre: [lathe(profile)], rim: [], metal: [], accent: [] };
  // Jante : couronne creuse, fond, rayons et moyeu.
  parts.rim.push(lathe([[0.2, -half + 0.02], [0.2, half - 0.05], [0.215, half - 0.02], [0.232, half - 0.012], [0.232, half - 0.03]]));
  parts.metal.push(new CylinderGeometry(0.155, 0.155, 0.025, segments).rotateZ(Math.PI / 2).translate(0.01, 0, 0));
  parts.tyre.push(new CylinderGeometry(0.2, 0.2, 0.02, segments).rotateZ(Math.PI / 2).translate(-0.05, 0, 0));
  const spokes = isDetailed ? 10 : 5;
  for (let i = 0; i < spokes; i += 1) {
    const size = [0.03, 0.18, isDetailed ? 0.034 : 0.06];
    const spoke = isDetailed ? rounded(size, [0.075, 0.12, 0], 0.01) : plain(size, [0.075, 0.12, 0]);
    // Rayons groupés par deux.
    const angle = isDetailed ? (Math.floor(i / 2) / 5) * Math.PI * 2 + (i % 2 ? 0.17 : -0.17) : (i / 5) * Math.PI * 2;
    parts.rim.push(spoke.rotateX(angle));
  }
  parts.accent.push(new CylinderGeometry(0.04, 0.05, 0.03, isDetailed ? 20 : 8).rotateZ(-Math.PI / 2).translate(0.095, 0, 0));
  if (isDetailed) {
    // Crampons : deux rangées décalées.
    const blocks = 36;
    for (let i = 0; i < blocks * 2; i += 1) {
      const row = i % 2 ? 1 : -1;
      const block = plain([0.09, 0.02, 0.034], [row * 0.055, radius - 0.01, 0]);
      parts.tyre.push(block.rotateX((i / (blocks * 2)) * Math.PI * 2));
    }
  }
  return parts;
}

// ---------------------------------------------------------------- Assemblage

const { document, scene, texture, mesh, write } = createAssetDocument('Voiture de rallye');
const material = (name, color, roughness, metallic = 0) =>
  document.createMaterial(name).setBaseColorFactor([...color, 1]).setRoughnessFactor(roughness).setMetallicFactor(metallic);

const materials = {
  paint: document
    .createMaterial('Carrosserie')
    .setBaseColorTexture(texture('Livree_couleur', paintColor))
    .setMetallicRoughnessTexture(texture('Livree_rugosite', paintRoughness))
    .setMetallicFactor(0),
  glass: material('Vitres', [0.012, 0.018, 0.026], 0.06),
  plastic: material('Plastique', [0.022, 0.024, 0.028], 0.62),
  accent: material('Accent orange', [1, 0.14, 0.01], 0.5),
  metal: material('Acier', [0.5, 0.52, 0.55], 0.35, 1),
  lamp: material('Phares', [0.95, 0.95, 0.9], 0.12).setEmissiveFactor([1, 0.86, 0.6]),
  tail: material('Feux', [0.5, 0.01, 0.01], 0.25).setEmissiveFactor([1, 0.03, 0.02]),
  tyre: material('Pneu', [0.03, 0.028, 0.027], 0.92),
  rim: material('Jante', [0.86, 0.87, 0.88], 0.35, 0.25),
};

function bodyParts(isDetailed) {
  const detail = isDetailed ? 0.75 : 0.34;
  const merged = {};
  const box = isDetailed ? rounded : plain;
  for (const parts of [shell(detail), cabin(detail), details(box, isDetailed)]) {
    for (const [name, geometries] of Object.entries(parts)) (merged[name] ??= []).push(...geometries);
  }
  merged.paint = merged.paint.map(mapPaint);
  return merged;
}

const WHEELS = {
  Roue_AVG: [1, WHEEL.front],
  Roue_AVD: [-1, WHEEL.front],
  Roue_ARG: [1, WHEEL.rear],
  Roue_ARD: [-1, WHEEL.rear],
};
for (const [level, isDetailed] of [true, false].entries()) {
  const body = `Carrosserie_LOD${level}`;
  scene.addChild(document.createNode(body).setMesh(mesh(body, bodyParts(isDetailed), materials)));
  const shared = mesh(`Roue_LOD${level}`, wheel(isDetailed), materials);
  for (const [name, [side, z]] of Object.entries(WHEELS)) {
    const node = document.createNode(`${name}_LOD${level}`).setMesh(shared);
    node.setTranslation([side * WHEEL.x, WHEEL.radius, z]).setRotation(side > 0 ? [0, 0, 0, 1] : [0, 1, 0, 0]);
    scene.addChild(node);
  }
}
await write(OUT);
