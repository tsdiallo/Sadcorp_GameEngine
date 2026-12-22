import {
  OrbitControls,
  THREE,
  TransformControls,
  type Game,
  type GameContext,
  type Level,
  type LevelData,
  type Vec3,
} from '@engine';
import { isSameItem, listItems, placementOf, findTrigger, type ItemRef, type Placement } from './items.ts';

export type GizmoMode = 'translate' | 'rotate' | 'scale';

const { degToRad, radToDeg } = THREE.MathUtils;
const COLORS = { spawn: '#4db5ff', trigger: '#ff9f43', zone: '#8be05a', path: '#ffe9c4', selection: '#ffffff' };
const CLICK_SLOP = 5; // px : au-delà, c'est un glissement de caméra
const SCALE_PIXELS = 120; // px de glissement pour doubler la taille
const MOVE_KEYS: Readonly<Record<string, readonly [right: number, forward: number]>> = {
  KeyW: [0, 1], KeyS: [0, -1], KeyA: [-1, 0], KeyD: [1, 0],
  ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0],
};
const RING_POINTS = 96;

export interface StageEvents {
  onSelect(item: ItemRef | null): void;
  /** Poignée relâchée : nouvelle place de l'élément, avant arrondi. */
  onMove(item: ItemRef, placement: Placement): void;
}

export interface Stage extends Game {
  readonly level: Level;
  /** Accorde la scène à un niveau. */
  show(data: LevelData): Promise<void>;
  select(item: ItemRef | null): void;
  setMode(mode: GizmoMode): void;
  /** Amène la caméra devant un élément. */
  focus(item: ItemRef): void;
  /** Point du sol au centre de la vue, où poser un nouvel élément. */
  dropPoint(): { x: number; z: number };
  dispose(): void;
}

/** Aides d'édition : toujours lisibles, quelles que soient la brume et la lumière du niveau. */
const lineMaterial = (color: string) => new THREE.LineBasicMaterial({ color, fog: false, toneMapped: false });
const solidMaterial = (color: string, opacity = 1) =>
  new THREE.MeshBasicMaterial({ color, fog: false, toneMapped: false, transparent: opacity < 1, opacity, depthWrite: opacity === 1, side: THREE.DoubleSide });

interface Marker {
  readonly item: ItemRef;
  readonly shape: string;
  readonly object: THREE.Group;
  /** Anneau posé sur le relief, pour une zone de végétation. */
  readonly ring?: THREE.Line;
}

export async function createStage({ scene, camera, loadLevel }: GameContext, view: HTMLElement, data: LevelData, events: StageEvents): Promise<Stage> {
  camera.fov = 50;
  camera.far = 1500;
  camera.updateProjectionMatrix();
  // Sans physique : rien ne tombe ni ne bouge pendant l'édition.
  const level = await loadLevel(data, { physics: false });
  const { terrain } = level;
  const abort = new AbortController();
  const { signal } = abort;

  const aids = new THREE.Group();
  scene.add(aids);
  const materials = {
    spawn: solidMaterial(COLORS.spawn),
    trigger: solidMaterial(COLORS.trigger),
    triggerFill: solidMaterial(COLORS.trigger, 0.16),
    triggerLine: lineMaterial(COLORS.trigger),
    zone: solidMaterial(COLORS.zone),
    zoneLine: lineMaterial(COLORS.zone),
    pathLine: lineMaterial(COLORS.path),
  };
  const shapes = {
    arrow: new THREE.ConeGeometry(0.55, 1.6, 4).rotateX(Math.PI / 2).translate(0, 1.2, 0.8),
    mast: new THREE.CylinderGeometry(0.07, 0.07, 1.2, 8).translate(0, 0.6, 0),
    knob: new THREE.OctahedronGeometry(0.45),
    box: new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0),
    cylinder: new THREE.CylinderGeometry(0.5, 0.5, 1, 40).translate(0, 0.5, 0),
  };
  const edges = { box: new THREE.EdgesGeometry(shapes.box), cylinder: new THREE.EdgesGeometry(shapes.cylinder) };

  /** Ligne posée juste au-dessus du sol. */
  const drape = (line: THREE.Line, points: readonly (readonly [x: number, z: number])[]) => {
    line.geometry.dispose();
    line.geometry = new THREE.BufferGeometry().setFromPoints(points.map(([x, z]) => new THREE.Vector3(x, terrain.height(x, z) + 0.25, z)));
  };
  const pathLines = level.path ? [-1, 1].map(() => new THREE.Line(new THREE.BufferGeometry(), materials.pathLine)) : [];
  aids.add(...pathLines);
  const drapePath = () => {
    const { path } = level;
    if (!path) return;
    pathLines.forEach((line, i) => {
      const side = (i ? 1 : -1) * path.halfWidth;
      drape(line, Array.from({ length: 401 }, (_, k) => {
        const { x, z } = path.point(path.closed && k === 400 ? 0 : k / 400, side);
        return [x, z];
      }));
    });
  };

  const orbit = new OrbitControls(camera, view);
  orbit.enableDamping = true;
  orbit.dampingFactor = 0.12;
  orbit.maxPolarAngle = degToRad(88);
  orbit.minDistance = 2;
  orbit.maxDistance = 400;

  const gizmo = new TransformControls(camera, view);
  gizmo.setSize(0.9);
  const outline = new THREE.BoxHelper(new THREE.Object3D(), COLORS.selection);
  Object.assign(outline.material, { fog: false, toneMapped: false });
  outline.visible = false;
  scene.add(gizmo.getHelper(), outline);

  let markers: Marker[] = [];
  let selected: ItemRef | null = null;
  let mode: GizmoMode = 'translate';
  /** Hauteur au-dessus du sol au début du geste : un objet glissé à plat suit le relief. */
  let heldHeight = 0;
  /** Échelle et pointeur au début du geste, puis pointeur actuel. */
  const heldScale = new THREE.Vector3();
  const [grabbed, pointed] = [new THREE.Vector2(), new THREE.Vector2()];

  const targetOf = (item: ItemRef): THREE.Object3D | null =>
    item.kind === 'object'
      ? (level.objects.find(({ id }) => id === item.id)?.object ?? null)
      : (markers.find((marker) => isSameItem(marker.item, item))?.object ?? null);

  const createMarker = (item: ItemRef, shape: string): Marker => {
    const object = new THREE.Group();
    aids.add(object);
    if (item.kind === 'spawn') {
      object.add(new THREE.Mesh(shapes.arrow, materials.spawn), new THREE.Mesh(shapes.mast, materials.spawn));
      return { item, shape, object };
    }
    const knob = new THREE.Mesh(shapes.knob, item.kind === 'trigger' ? materials.trigger : materials.zone);
    knob.name = 'knob';
    object.add(knob);
    if (item.kind === 'zone') {
      const ring = new THREE.Line(new THREE.BufferGeometry(), materials.zoneLine);
      ring.raycast = () => {};
      aids.add(ring);
      return { item, shape, object, ring };
    }
    const outlineKind = shape === 'cylinder' ? 'cylinder' : 'box';
    const fill = new THREE.Mesh(shapes[outlineKind], materials.triggerFill);
    const frame = new THREE.LineSegments(edges[outlineKind], materials.triggerLine);
    fill.raycast = frame.raycast = () => {}; // Sélection par le losange : le volume cacherait les objets qu'il contient.
    object.add(fill, frame);
    return { item, shape, object };
  };

  /** Le losange garde sa taille quand la zone s'étire. */
  const tidy = ({ item, object, ring }: Marker) => {
    const knob = object.getObjectByName('knob');
    const { x, y, z } = object.scale;
    knob?.scale.set(1 / x, 1 / y, 1 / z);
    knob?.position.set(0, item.kind === 'zone' ? 2 : 1 + 0.6 / y, 0);
    if (!ring) return;
    const radius = Math.max(x, z);
    drape(ring, Array.from({ length: RING_POINTS + 1 }, (_, i) => {
      const angle = (i / RING_POINTS) * Math.PI * 2;
      return [object.position.x + Math.sin(angle) * radius, object.position.z + Math.cos(angle) * radius];
    }));
  };

  const removeMarker = ({ object, ring }: Marker) => {
    object.removeFromParent();
    ring?.geometry.dispose();
    ring?.removeFromParent();
  };

  const syncMarkers = (next: LevelData) => {
    const former = markers;
    markers = listItems(next)
      .filter(({ kind }) => kind !== 'object')
      .map((item) => {
        const shape = (item.kind === 'trigger' && findTrigger(next, item.id)?.shape) || item.kind;
        const marker = former.find((entry) => isSameItem(entry.item, item) && entry.shape === shape) ?? createMarker(item, shape);
        const { position: [x, y, z], rotation, scale } = placementOf(next, item)!;
        marker.object.position.set(x, terrain.height(x, z) + y, z);
        marker.object.rotation.set(0, degToRad(rotation[1]), 0);
        marker.object.scale.set(...scale);
        tidy(marker);
        return marker;
      });
    for (const marker of former) if (!markers.includes(marker)) removeMarker(marker);
  };

  const outlineSelection = () => {
    const target = selected && targetOf(selected);
    outline.visible = selected?.kind === 'object' && target !== null;
    if (target && outline.visible) outline.setFromObject(target);
  };

  /** Pose la poignée sur la sélection, avec les seuls axes qui ont un sens pour elle. */
  const syncGizmo = () => {
    const target = selected && targetOf(selected);
    outlineSelection();
    const allowed = !selected || !target ? [] : { object: ['translate', 'rotate', 'scale'], trigger: ['translate', 'rotate', 'scale'], zone: ['translate', 'scale'], spawn: ['translate', 'rotate'] }[selected.kind];
    if (!target || !allowed.includes(mode)) return void gizmo.detach();
    gizmo.setMode(mode);
    const isFree = selected!.kind === 'object';
    const isFlat = selected!.kind === 'zone';
    gizmo.showX = gizmo.showZ = mode !== 'rotate' || isFree;
    gizmo.showY = !isFlat;
    gizmo.setSpace(mode === 'translate' ? 'world' : 'local');
    if (gizmo.object !== target) gizmo.attach(target);
  };

  const readPlacement = (item: ItemRef, { position, quaternion, scale }: THREE.Object3D): Placement => {
    const { x, y, z } = new THREE.Euler().setFromQuaternion(quaternion);
    const ahead = new THREE.Vector3(0, 0, 1).applyQuaternion(quaternion);
    const rotation: Vec3 = item.kind === 'object' ? [radToDeg(x), radToDeg(y), radToDeg(z)] : [0, radToDeg(Math.atan2(ahead.x, ahead.z)), 0];
    return {
      position: [position.x, position.y - terrain.height(position.x, position.z), position.z],
      rotation,
      scale: [Math.abs(scale.x), Math.abs(scale.y), Math.abs(scale.z)],
    };
  };

  gizmo.addEventListener('dragging-changed', ({ value }) => (orbit.enabled = !value));
  gizmo.addEventListener('mouseDown', () => {
    const { position: { x, y, z }, scale } = gizmo.object!;
    heldHeight = y - terrain.height(x, z);
    heldScale.copy(scale);
    grabbed.copy(pointed);
  });
  gizmo.addEventListener('objectChange', () => {
    const { object } = gizmo;
    if (!object) return;
    if (mode === 'translate') {
      const { x, z } = object.position;
      if (!gizmo.axis?.includes('Y') || gizmo.axis === 'XYZ') object.position.y = terrain.height(x, z) + heldHeight;
    }
    // La poignée centrale divise par la distance au centre : saisie en plein milieu, elle s'emballerait.
    if (mode === 'scale' && gizmo.axis === 'XYZ') {
      object.scale.copy(heldScale).multiplyScalar(2 ** ((pointed.x - grabbed.x + grabbed.y - pointed.y) / SCALE_PIXELS));
    }
    const marker = markers.find((entry) => entry.object === object);
    if (marker) tidy(marker);
    outlineSelection();
  });
  gizmo.addEventListener('mouseUp', () => {
    if (selected && gizmo.object) events.onMove(selected, readPlacement(selected, gizmo.object));
  });

  // En phase de capture : lu avant que la poignée ne traite le même événement.
  for (const type of ['pointerdown', 'pointermove'] as const) {
    view.addEventListener(type, ({ clientX, clientY }) => pointed.set(clientX, clientY), { signal, capture: true });
  }

  // Un clic sélectionne ; un glissement tourne la vue.
  let pressed: { x: number; y: number; onGizmo: boolean } | null = null;
  const pick = (event: PointerEvent): ItemRef | null => {
    const { left, top, width, height } = view.getBoundingClientRect();
    const pointer = new THREE.Vector2(((event.clientX - left) / width) * 2 - 1, 1 - ((event.clientY - top) / height) * 2);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(pointer, camera);
    const candidates = [
      ...markers.map(({ item, object }) => ({ item, object: object as THREE.Object3D })),
      ...level.objects.map(({ id, object }) => ({ item: { kind: 'object', id } as const, object })),
    ];
    const hits = candidates.flatMap(({ item, object }) => {
      const hit = ray.intersectObject(object, true)[0];
      return hit ? [{ item, distance: hit.distance }] : [];
    });
    return hits.sort((a, b) => a.distance - b.distance)[0]?.item ?? null;
  };
  view.addEventListener('pointerdown', (event) => {
    pressed = event.button === 0 ? { x: event.clientX, y: event.clientY, onGizmo: gizmo.axis !== null } : null;
  }, { signal });
  view.addEventListener('pointerup', (event) => {
    if (!pressed || pressed.onGizmo || Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > CLICK_SLOP) return;
    events.onSelect(pick(event));
  }, { signal });

  const held = new Set<string>();
  const isTyping = (target: EventTarget | null) => target instanceof HTMLElement && target.matches('input:not([type=range]), select, textarea');
  window.addEventListener('keydown', (event) => {
    if (event.code in MOVE_KEYS && !event.ctrlKey && !event.metaKey && !isTyping(event.target)) held.add(event.code);
  }, { signal });
  window.addEventListener('keyup', (event) => held.delete(event.code), { signal });
  window.addEventListener('blur', () => held.clear(), { signal });

  const look = (target: THREE.Vector3, distance: number, heading: number) => {
    orbit.target.copy(target);
    camera.position.set(target.x - Math.sin(heading) * distance, target.y + distance * 0.55, target.z - Math.cos(heading) * distance);
    orbit.update();
  };
  const [step, right, ahead] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];

  drapePath();
  syncMarkers(data);
  look(level.spawn.position, 26, level.spawn.heading + 0.5);

  return {
    level,
    async show(next) {
      const before = terrain.version;
      await level.apply(next);
      if (terrain.version !== before) drapePath();
      // Un appel plus récent a pu passer devant : on montre toujours l'état réel du niveau.
      syncMarkers(level.data);
      syncGizmo();
    },
    select(item) {
      selected = item;
      syncGizmo();
    },
    setMode(next) {
      mode = next;
      syncGizmo();
    },
    focus(item) {
      const target = targetOf(item);
      if (!target) return;
      const offset = camera.position.clone().sub(orbit.target);
      const size = new THREE.Box3().setFromObject(target).getSize(new THREE.Vector3()).length();
      const distance = Math.min(120, Math.max(9, size * 1.6));
      look(target.position, distance, Math.atan2(-offset.x, -offset.z));
    },
    dropPoint() {
      const limit = terrain.size / 2 - 5;
      const { x, z } = orbit.target;
      return { x: THREE.MathUtils.clamp(x, -limit, limit), z: THREE.MathUtils.clamp(z, -limit, limit) };
    },
    update(dt) {
      if (held.size === 0) return;
      camera.getWorldDirection(ahead).setY(0).normalize();
      right.set(-ahead.z, 0, ahead.x);
      step.set(0, 0, 0);
      for (const code of held) {
        const [sideways, forward] = MOVE_KEYS[code]!;
        step.addScaledVector(right, sideways).addScaledVector(ahead, forward);
      }
      // Plus vite de loin : traverser la carte ou ajuster un détail demandent le même geste.
      step.setLength(step.length() > 0 ? Math.max(6, camera.position.distanceTo(orbit.target) * 0.9) * dt : 0);
      camera.position.add(step);
      orbit.target.add(step);
      const lift = terrain.height(orbit.target.x, orbit.target.z) - orbit.target.y;
      orbit.target.y += lift * 0.15;
      camera.position.y += lift * 0.15;
    },
    render() {
      orbit.update();
      const floor = terrain.height(camera.position.x, camera.position.z) + 0.6;
      if (camera.position.y < floor) camera.position.y = floor;
    },
    dispose() {
      abort.abort();
      gizmo.detach();
      gizmo.dispose();
      orbit.dispose();
      markers.forEach(removeMarker);
      for (const line of pathLines) line.geometry.dispose();
      outline.dispose();
      for (const item of [...Object.values(materials), ...Object.values(shapes), ...Object.values(edges)]) item.dispose();
    },
  };
}
