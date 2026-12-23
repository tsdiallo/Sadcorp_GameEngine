import { AssetError, createAssetGallery, loadAsset, readCatalog, startEngine, THREE, type GameAsset } from '@engine';
import { LIGHTINGS, type LightingId } from './lighting.ts';
import { createStage, type Stage } from './stage.ts';
import { VIEWS, type ViewId } from './views.ts';

declare global {
  interface Window {
    /** Pilotage par les scripts (planche-contact, `npm run verify`). */
    __STUDIO__?: Pick<Stage, 'setReference' | 'describeShot' | 'captureLight' | 'captureLevelLight'> & {
      setLighting(id: LightingId): void;
      setView(id: ViewId): void;
    };
  }
}

function element<T extends HTMLElement>(selector: string): T {
  const found = document.querySelector<T>(selector);
  if (!found) throw new Error(`Élément introuvable : ${selector}`);
  return found;
}

const container = element('#stage');
const info = element('#info');
const number = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 });

function setInfo(state: 'loading' | 'ready' | 'error', text: string): void {
  info.dataset.state = state;
  info.textContent = text;
}

function describe(name: string, { dimensions, lods, collider, lightmap }: GameAsset): string {
  const size = [dimensions.x, dimensions.y, dimensions.z].map((value) => number.format(value)).join(' × ');
  return [
    name,
    `${size} m (largeur × hauteur × profondeur)`,
    `${number.format(lods[0]?.triangles ?? 0)} triangles`,
    lods.length > 1 ? `${lods.length} niveaux de détail` : 'sans LOD',
    `collider : ${collider.shape === 'box' ? 'boîte' : 'capsule'}`,
    ...(lightmap ? [`lumière précalculée (${lightmap.light})`] : []),
  ].join(' · ');
}

/** Ajoute un groupe de boutons à choix unique et retourne la fonction qui marque le choix actif. */
function choices<Id extends string>(
  parent: HTMLElement,
  items: Readonly<Record<Id, { readonly label: string }>>,
  onSelect: (id: Id) => void,
): (active: Id | null) => void {
  const buttons = (Object.keys(items) as Id[]).map((id) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = items[id].label;
    button.addEventListener('click', () => onSelect(id));
    parent.append(button);
    return { id, button };
  });
  return (active) => {
    for (const { id, button } of buttons) button.setAttribute('aria-pressed', String(id === active));
  };
}

function toggle(button: HTMLElement, onChange: (pressed: boolean) => void): (pressed: boolean) => void {
  const mark = (pressed: boolean) => button.setAttribute('aria-pressed', String(pressed));
  button.addEventListener('click', () => {
    const pressed = button.getAttribute('aria-pressed') !== 'true';
    mark(pressed);
    onChange(pressed);
  });
  return mark;
}

function connect(stage: Stage): void {
  const markLighting = choices(element('#lightings'), LIGHTINGS, setLighting);
  const markView = choices(element('#views'), VIEWS, setView);
  const markTurntable = toggle(element('#turntable'), (enabled) => {
    stage.setTurntable(enabled);
    markView(null);
  });
  toggle(element('#collider'), (visible) => stage.setColliderVisible(visible));
  markView(null);
  setLighting('neutral');

  function setLighting(id: LightingId): void {
    stage.setLighting(id);
    markLighting(id);
  }
  function setView(id: ViewId): void {
    stage.setView(id);
    markView(id);
    markTurntable(false);
  }

  let lastRequest = 0;
  async function open(name: string, source: string | Promise<ArrayBuffer>, lightmap?: string): Promise<void> {
    lastRequest += 1;
    const request = lastRequest;
    setInfo('loading', `Chargement de ${name}…`);
    try {
      const asset = await loadAsset(await source, lightmap ? { lightmap } : {});
      // Un fichier plus récent a été ouvert entre-temps.
      if (request !== lastRequest) return asset.dispose();
      stage.show(asset);
      stage.setFixed(asset.lightmap !== undefined);
      setInfo('ready', describe(name, asset));
    } catch (error) {
      if (request !== lastRequest) return;
      // Un asset refusé est un résultat normal de l'outil, pas une panne.
      if (!(error instanceof AssetError)) console.error(error);
      setInfo('error', `${name} : ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  void readCatalog()
    .then((catalog) => {
      element('#library summary').textContent = `Bibliothèque (${catalog.length})`;
      createAssetGallery(element('#library'), catalog, ({ name, glb }) => void open(name, glb));
    })
    .catch((error: unknown) => setInfo('error', (error as Error).message));

  const input = element<HTMLInputElement>('#file');
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) void open(file.name, file.arrayBuffer());
    input.value = ''; // permet de rouvrir le même fichier après un réexport
  });
  window.addEventListener('dragover', (event) => {
    event.preventDefault();
    document.body.classList.add('dropping');
  });
  window.addEventListener('dragleave', (event) => {
    if (event.relatedTarget === null) document.body.classList.remove('dropping');
  });
  window.addEventListener('drop', (event) => {
    event.preventDefault();
    document.body.classList.remove('dropping');
    const file = event.dataTransfer?.files[0];
    if (file) void open(file.name, file.arrayBuffer());
  });

  container.addEventListener('pointerdown', (event) => container.setPointerCapture(event.pointerId));
  container.addEventListener('pointermove', (event) => {
    if (!container.hasPointerCapture(event.pointerId)) return;
    stage.setTurntable(false);
    stage.orbit(event.movementX * 0.008, event.movementY * 0.006);
    markTurntable(false);
    markView(null);
  });
  container.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      stage.zoom(Math.exp(event.deltaY * 0.001));
    },
    { passive: false },
  );

  const { setReference, describeShot, captureLight, captureLevelLight } = stage;
  window.__STUDIO__ = { setLighting, setView, setReference, describeShot, captureLight, captureLevelLight };
  element('#panel').hidden = false;

  // ?asset=./assets/decor.glb&lightmap=./assets/decor.lightmap.json
  const query = new URLSearchParams(location.search);
  const url = query.get('asset');
  if (url) void open(url.split('/').at(-1) ?? url, url, query.get('lightmap') ?? undefined);
}

let stage: Stage | undefined;
const engine = await startEngine(container, (context) => (stage = createStage(context)), {
  toneMapping: THREE.NeutralToneMapping,
});
if (engine && stage) connect(stage);
