import {
  createAssetGallery, EMPTY_LEVEL, formatLevel, LevelError, parseLevel, readCatalog, readLevel, startEngine, THREE, watchLevel, type Engine, type LevelData,
} from '@engine';
import { createButton } from './fields.ts';
import { LevelHistory } from './history.ts';
import { addObject, addTrigger, addZone, besideSpawn, duplicateItem, listItems, isSameItem, movePlacement, removeItem, type ItemRef } from './items.ts';
import { createPanel } from './panel.ts';
import { createStage, type GizmoMode, type Stage } from './stage.ts';

declare global {
  interface Window {
    /** État de l'éditeur, lu par `npm run verify`. */
    __EDITOR__?: { readonly level: LevelData; readonly selected: ItemRef | null; readonly stage: Stage; readonly engine: Engine };
  }
}

const LEVEL_URL = './level.json';
let catalogProblem = '';

function element<T extends HTMLElement>(selector: string): T {
  const found = document.querySelector<T>(selector);
  if (!found) throw new Error(`Élément introuvable : ${selector}`);
  return found;
}

const view = element('#view');
const status = element('#status');
const HELP = 'Glisser : tourner la vue · clic droit : la décaler · molette : zoom · ZQSD : se déplacer · T R E : poignée · Suppr : effacer · Ctrl + D : dupliquer';

function say(text: string, state: 'info' | 'done' | 'error' = 'info'): void {
  status.dataset.state = state;
  status.textContent = text;
}

const explain = (error: unknown) => (error instanceof LevelError ? error.problems.join('\n') : String((error as Error).message ?? error));

let history = new LevelHistory(EMPTY_LEVEL);
let selected: ItemRef | null = null;
let engine: Engine | null = null;
let stage: Stage | null = null;
let test: { readonly frame: HTMLIFrameElement; readonly url: string } | null = null;

const panel = createPanel(document, {
  current: () => history.current,
  preview(level) {
    history.preview(level);
    void draw();
  },
  commit,
  select(item) {
    select(item);
    stage?.focus(item);
  },
  duplicate,
  remove,
});

function refresh(): void {
  element('#title').textContent = `${history.current.name}${history.isDirty ? ' · non exporté' : ''}`;
  document.title = `${history.current.name} · Éditeur de niveaux`;
  element<HTMLButtonElement>('#undo').disabled = !history.canUndo;
  element<HTMLButtonElement>('#redo').disabled = !history.canRedo;
  panel.refresh(history.current, selected);
}

/** Montre le niveau en cours dans la vue. Un modèle illisible est signalé, l'éditeur reste utilisable. */
async function draw(): Promise<void> {
  try {
    await stage?.show(history.current);
  } catch (error) {
    say(explain(error), 'error');
  }
}

function update(): void {
  if (selected && !listItems(history.current).some((item) => isSameItem(item, selected))) {
    selected = null;
    stage?.select(null);
  }
  refresh();
  void draw();
}

function commit(level: LevelData): void {
  try {
    history.commit(parseLevel(level));
    say(HELP);
  } catch (error) {
    say(explain(error), 'error');
  }
  update();
}

function select(item: ItemRef | null): void {
  selected = item;
  stage?.select(item);
  refresh();
}

function add([level, item]: readonly [LevelData, ItemRef]): void {
  commit(level);
  selected = item;
  refresh();
  // L'objet n'existe dans la vue qu'une fois son modèle chargé.
  void draw().then(() => stage?.select(selected));
}

function duplicate(): void {
  const added = selected && duplicateItem(history.current, selected);
  if (added) add(added);
}

function remove(): void {
  if (selected && selected.kind !== 'spawn') commit(removeItem(history.current, selected));
}

function setMode(mode: GizmoMode): void {
  stage?.setMode(mode);
  for (const button of element('#modes').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  }
}

/** Ouvre un niveau. Le chemin et le ciel sont fixés au démarrage du moteur : on le relance. */
async function open(level: LevelData): Promise<void> {
  history = new LevelHistory(level);
  selected = null;
  if (stage && !stage.level.needsReload(level)) {
    stage.select(null);
    refresh();
    return draw();
  }
  stage?.dispose();
  stage = null;
  await engine?.dispose();
  refresh();
  engine = await startEngine(
    view,
    async (context) =>
      (stage = await createStage(context, view, level, {
        onSelect: select,
        onMove: (item, placement) => commit(movePlacement(history.current, item, placement)),
      })),
    { toneMapping: THREE.ACESFilmicToneMapping },
  );
  if (!engine || !stage) return;
  setMode('translate');
  window.__EDITOR__ = {
    get level() {
      return history.current;
    },
    get selected() {
      return selected;
    },
    stage,
    engine,
  };
}

async function exportLevel(): Promise<void> {
  const text = formatLevel(history.current);
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: 'level.json' });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  history.markSaved();
  refresh();
  const isCopied = await navigator.clipboard.writeText(text).then(() => true, () => false);
  say(
    `level.json téléchargé${isCopied ? ' et copié dans le presse-papiers' : ' (le navigateur a refusé la copie)'}. Place-le dans games/<jeu>/public/.`,
    'done',
  );
}

/** Lance le vrai jeu avec le niveau en cours, dans un cadre détruit au retour : rien n'en reste en mémoire. */
function play(): void {
  if (!engine || test) return;
  engine.pause();
  const url = URL.createObjectURL(new Blob([formatLevel(history.current)], { type: 'application/json' }));
  const query = new URLSearchParams(location.search);
  query.set('level', url);
  const frame = document.createElement('iframe');
  frame.id = 'test';
  frame.title = 'Niveau en test';
  frame.allow = 'autoplay; gamepad; fullscreen';
  frame.src = `./?${query}`;
  frame.addEventListener('load', () => {
    frame.contentWindow?.focus();
    frame.contentWindow?.addEventListener('keydown', (event) => event.key === 'Escape' && stopTest());
  });
  document.body.append(frame);
  document.body.classList.add('testing');
  element('#play').textContent = "Revenir à l'éditeur";
  test = { frame, url };
}

function stopTest(): void {
  if (!test) return;
  test.frame.remove();
  URL.revokeObjectURL(test.url);
  test = null;
  document.body.classList.remove('testing');
  element('#play').textContent = 'Tester le niveau';
  engine?.resume();
  say(HELP);
}

const travel = (direction: 'undo' | 'redo') => {
  history[direction]();
  say(HELP);
  update();
};

element('#undo').addEventListener('click', () => travel('undo'));
element('#redo').addEventListener('click', () => travel('redo'));
element('#export').addEventListener('click', () => void exportLevel());
element('#play').addEventListener('click', () => (test ? stopTest() : play()));
element('#modes').addEventListener('click', ({ target }) => {
  const { mode } = (target as HTMLElement).dataset;
  if (mode) setMode(mode as GizmoMode);
});

const file = element<HTMLInputElement>('#file');
file.addEventListener('change', async () => {
  const chosen = file.files?.[0];
  file.value = ''; // permet de rouvrir le même fichier
  if (!chosen) return;
  try {
    await open(parseLevel(await chosen.text()));
    say(`${chosen.name} ouvert.`, 'done');
  } catch (error) {
    say(explain(error), 'error');
  }
});

window.addEventListener('keydown', (event) => {
  if (test || (event.target instanceof HTMLElement && event.target.matches('input:not([type=range]), select'))) return;
  const key = event.key.toLowerCase();
  if (event.ctrlKey || event.metaKey) {
    if (key === 'z') travel(event.shiftKey ? 'redo' : 'undo');
    else if (key === 'y') travel('redo');
    else if (key === 'd') duplicate();
    else return;
    return event.preventDefault();
  }
  const mode = ({ t: 'translate', r: 'rotate', e: 'scale' } as const)[key];
  if (mode) setMode(mode);
  else if (key === 'delete' || key === 'backspace') remove();
  else if (key === 'escape') select(null);
});

window.addEventListener('beforeunload', (event) => {
  if (history.isDirty) event.preventDefault();
});

/** Fichier modifié sur le disque, par une personne ou par un agent : repris, sauf si des modifications seraient perdues. */
watchLevel(LEVEL_URL, (level) => {
  if (formatLevel(level) === formatLevel(history.current)) return;
  if (history.isDirty) say("level.json vient de changer sur le disque. Exporte d'abord tes modifications, ou recharge la page pour le reprendre.", 'error');
  else void open(level).then(() => say('level.json a changé sur le disque : version reprise.', 'done'));
});

const drop = (create: (level: LevelData, x: number, z: number) => readonly [LevelData, ItemRef]) => {
  if (!stage) return;
  const { x, z } = stage.dropPoint();
  add(create(history.current, x, z));
};
const catalog = await readCatalog().catch((error: unknown) => {
  catalogProblem = explain(error);
  return [];
});
createAssetGallery(element('#assets'), catalog, ({ glb }) => {
  drop((level, x, z) => {
    const place = besideSpawn(level, x, z);
    return addObject(level, glb, place.x, place.z);
  });
});
element('#zones').append(
  createButton('Zone de déclenchement', () => drop(addTrigger)),
  createButton('Zone de végétation', () => drop(addZone)),
);

try {
  await open(await readLevel(LEVEL_URL));
  if (catalogProblem) say(catalogProblem, 'error');
  else say(HELP);
} catch (error) {
  await open(EMPTY_LEVEL);
  const isMissing = error instanceof LevelError && error.isMissing;
  say(isMissing ? "Ce jeu n'a pas encore de level.json : tu pars d'un niveau vide." : explain(error), isMissing ? 'info' : 'error');
}
