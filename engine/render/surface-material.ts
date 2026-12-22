import {
  Color,
  Mesh,
  MeshPhysicalNodeMaterial,
  type Material,
  type MeshStandardMaterial,
  type Node,
  type Object3D,
  type Texture,
  type TextureNode,
} from 'three/webgpu';
import {
  cameraViewMatrix,
  color,
  float,
  materialColor,
  materialMetalness,
  materialRoughness,
  mix,
  normalGeometry,
  normalWorldGeometry,
  positionGeometry,
  positionWorld,
  smoothstep,
  texture,
  transformNormalToView,
  vec3,
  vec4,
} from 'three/tsl';
import { surfaceTexture, type SurfaceKind } from './surface-maps.ts';

export interface SurfaceOptions {
  readonly surface: SurfaceKind;
  /** Côté du motif, en mètres. */
  readonly size?: number;
  /** Force du relief. 1 = tel que généré. */
  readonly relief?: number;
  /** Écart de rugosité entre zones usées et zones ternes. */
  readonly wear?: number;
  /** Assombrissement des creux, de 0 à 1. */
  readonly cavity?: number;
  /** `world` pour un décor fixe ou instancié, `local` pour un objet qui bouge. */
  readonly anchor?: 'world' | 'local';
  readonly color?: string;
  readonly roughness?: number;
  readonly metalness?: number;
  /** Vernis transparent par-dessus la matière, de 0 à 1 : carrosserie, bois verni. */
  readonly clearcoat?: number;
  readonly flatShading?: boolean;
  /** Teinte imprimée ou peinte, en coordonnées UV. */
  readonly map?: Texture;
  /** Poussière déposée sous cette hauteur, en mètres dans le repère de l'objet. */
  readonly dust?: { readonly height: number; readonly amount: number; readonly color: string };
}

type Vec2 = Node<'vec2'>;
type Vec3 = Node<'vec3'>;
type Vec4 = Node<'vec4'>;
type Float = Node<'float'>;

export interface SurfaceSample {
  /** À ajouter à la normale, dans le repère des positions fournies. */
  readonly bend: Vec3;
  /** Entre -1 et 1. */
  readonly rough: Float;
  /** 0 au fond d'un creux, 1 en saillie. */
  readonly height: Float;
}

/**
 * Lit une matière sans coordonnées UV, projetée selon les trois axes : aucun étirement, quelle que soit la forme.
 * Sans `isDetailed`, seul l'axe dominant est lu.
 */
export function sampleSurface(kind: SurfaceKind, position: Vec3, normal: Vec3, isDetailed: boolean): SurfaceSample {
  const map = surfaceTexture(kind, isDetailed);
  const read = (at: Vec2) => texture(map, at) as unknown as TextureNode & Vec4;
  const tilt = (value: Vec4) => value.xy.mul(255 / 127).sub(128 / 127);
  const facing = normal.abs();
  if (isDetailed) {
    const sharp = facing.mul(facing).mul(facing).mul(facing);
    const share = sharp.div(sharp.x.add(sharp.y).add(sharp.z)).toVar();
    const [x, y, z] = [read(position.zy as Vec2), read(position.xz as Vec2), read(position.xy as Vec2)] as const;
    const [tx, ty, tz] = [tilt(x), tilt(y), tilt(z)];
    const bend = vec3(0, tx.y, tx.x).mul(share.x).add(vec3(ty.x, 0, ty.y).mul(share.y)).add(vec3(tz.x, tz.y, 0).mul(share.z));
    const rest = x.zw.mul(share.x).add(y.zw.mul(share.y)).add(z.zw.mul(share.z)).toVar();
    return { bend: bend as Vec3, rough: rest.x.mul(2).sub(1) as Float, height: rest.y as Float };
  }
  const isX = facing.x.greaterThan(facing.y).and(facing.x.greaterThan(facing.z));
  const isY = facing.y.greaterThan(facing.z);
  const pick = (point: Vec3) => isX.select(point.zy, isY.select(point.xz, point.xy)) as unknown as Vec2;
  // Dérivées prises avant le choix de l'axe : pas de couture floue entre deux faces.
  const value = (read(pick(position)) as unknown as { grad(x: Vec2, y: Vec2): Vec4 })
    .grad(pick(position.dFdx() as Vec3), pick(position.dFdy() as Vec3));
  const found = vec4(value).toVar();
  const t = tilt(found as unknown as Vec4);
  const bend = isX.select(vec3(0, t.y, t.x), isY.select(vec3(t.x, 0, t.y), vec3(t.x, t.y, 0)));
  return { bend: bend as unknown as Vec3, rough: found.z.mul(2).sub(1) as Float, height: found.w as Float };
}

const isStandard = (material: Material): material is MeshStandardMaterial =>
  (material as Partial<MeshStandardMaterial>).isMeshStandardMaterial === true;

/**
 * Matériau physique complet : normale, rugosité et creux d'une matière générée, vernis et poussière en option.
 * `source` garde les textures et réglages d'un matériau existant, par exemple celui d'un `.glb`.
 */
export function createSurfaceMaterial(options: SurfaceOptions, isDetailed: boolean, source?: Material): MeshPhysicalNodeMaterial {
  const {
    surface, size = 1, relief = 1, wear = 0.15, cavity = 0.4, anchor = 'world', clearcoat = 0, flatShading = false, dust,
  } = options;
  const material = new MeshPhysicalNodeMaterial({ flatShading });
  if (source && isStandard(source)) {
    const { name, color: tint, map, roughness, roughnessMap, metalness, metalnessMap, normalMap, normalScale, emissive, emissiveMap, emissiveIntensity, side } = source;
    Object.assign(material, { name, map, roughness, roughnessMap, metalness, metalnessMap, normalMap, emissiveMap, emissiveIntensity, side });
    material.color.copy(tint);
    material.emissive.copy(emissive);
    material.normalScale.copy(normalScale);
  }
  if (options.color !== undefined) material.color.set(options.color);
  if (options.map) material.map = options.map;
  if (options.roughness !== undefined) material.roughness = options.roughness;
  if (options.metalness !== undefined) material.metalness = options.metalness;

  const isWorld = anchor === 'world';
  const position = (isWorld ? positionWorld : positionGeometry) as unknown as Vec3;
  const normal = (isWorld ? normalWorldGeometry : normalGeometry.normalize()) as unknown as Vec3;
  const sample = sampleSurface(surface, position.div(size) as Vec3, normal, isDetailed);
  // Une texture de normales fournie par le modèle garde la priorité.
  if (!material.normalMap) {
    const bent = normal.add(sample.bend.mul(relief)).normalize() as Vec3;
    material.normalNode = isWorld ? cameraViewMatrix.transformDirection(bent) : transformNormalToView(bent).normalize();
  }

  const hollow = mix(float(1 - cavity), float(1), smoothstep(0.1, 0.6, sample.height));
  let base = materialColor.mul(mix(float(1), hollow, 0.6)) as unknown as Vec3;
  let roughness = materialRoughness.add(sample.rough.mul(wear)) as unknown as Float;
  let coat = float(clearcoat) as unknown as Float;
  if (dust) {
    const settled = smoothstep(dust.height, dust.height * 0.25, position.y.add(sample.rough.mul(dust.height * 0.4)));
    const lying = smoothstep(0.75, 1, normal.y).mul(0.25);
    const veil = settled.max(lying).mul(dust.amount).saturate().toVar() as unknown as Float;
    base = mix(base, color(new Color(dust.color)), veil) as unknown as Vec3;
    roughness = mix(roughness, float(0.95), veil) as unknown as Float;
    coat = coat.mul(veil.oneMinus()) as unknown as Float;
    if (material.metalness > 0) material.metalnessNode = materialMetalness.mul(veil.oneMinus());
  }
  material.colorNode = base;
  material.roughnessNode = roughness.clamp(0.04, 1);
  material.aoNode = hollow;
  if (clearcoat > 0) {
    material.clearcoatNode = coat;
    material.clearcoatRoughnessNode = sample.rough.mul(0.04).add(0.07).clamp(0.03, 1);
    // Le vernis nappe le relief : il reflète la forme de la pièce, pas son grain.
    material.clearcoatNormalNode = isWorld ? cameraViewMatrix.transformDirection(normal) : transformNormalToView(normal).normalize();
  }
  return material;
}

/**
 * Remplace les matériaux d'un modèle, repérés par leur nom, par des matériaux physiques complets.
 * `fallback` habille tous ceux que `rules` ne cite pas. Retourne les nouveaux matériaux par nom.
 */
export function applySurfaces(
  root: Object3D,
  rules: Readonly<Record<string, SurfaceOptions>>,
  fallback: SurfaceOptions,
  isDetailed: boolean,
): Map<string, MeshPhysicalNodeMaterial> {
  const dressed = new Map<Material, MeshPhysicalNodeMaterial>();
  const dress = (material: Material) => {
    let next = dressed.get(material);
    if (!next) {
      const options = rules[material.name] ?? fallback;
      dressed.set(material, (next = createSurfaceMaterial({ ...options, anchor: 'local' }, isDetailed, material)));
      material.dispose();
    }
    return next;
  };
  root.traverse((part) => {
    if (!(part instanceof Mesh)) return;
    part.material = Array.isArray(part.material) ? part.material.map(dress) : dress(part.material as Material);
  });
  return new Map([...dressed.values()].map((material) => [material.name, material]));
}
