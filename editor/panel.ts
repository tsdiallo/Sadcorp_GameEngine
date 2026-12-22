import { LIGHTING_PRESETS, lightingSettings, TERRAIN_PRESETS, type LevelData, type LevelObjectData, type Vec3 } from '@engine';
import { choiceField, createButton, numberField, sliderField, textField, type FieldRow } from './fields.ts';
import {
  findObject, findTrigger, findZone, isSameItem, listItems, movePlacement, placementOf, updateObject, updateTrigger, updateZone,
  type ItemKind, type ItemRef, type Placement,
} from './items.ts';

const KINDS: Readonly<Record<ItemKind, string>> = { spawn: 'départ', object: 'objet', trigger: 'déclencheur', zone: 'plantes' };
const NAMES: Readonly<Record<ItemKind, string>> = { spawn: 'Départ du joueur', object: 'Objet', trigger: 'Zone de déclenchement', zone: 'Zone de végétation' };
const AXES = ['x', 'y', 'z'];

export interface PanelActions {
  readonly current: () => LevelData;
  /** Montre un changement en cours, sans l'ajouter à l'historique. */
  preview(level: LevelData): void;
  commit(level: LevelData): void;
  select(item: ItemRef): void;
  duplicate(): void;
  remove(): void;
}

export function createPanel(root: ParentNode, actions: PanelActions) {
  const find = (selector: string) => root.querySelector<HTMLElement>(selector)!;
  const { current, preview, commit } = actions;
  const [items, selection] = [find('#items'), find('#selection')];

  // Un préréglage choisi efface les réglages propres au niveau, sinon son effet serait en partie masqué.
  const terrain = choiceField('Relief', TERRAIN_PRESETS, (preset) =>
    commit({ ...current(), terrain: { preset, seed: current().terrain.seed } }),
  );
  const setSeed = (seed: number) =>
    commit({ ...current(), terrain: { ...current().terrain, seed: Math.min(999_999, Math.max(0, Math.round(seed))) } });
  const seed = numberField('Graine', [''], 1, ([value]) => setSeed(value!));
  seed.element.querySelector('.values')!.append(createButton('Au hasard', () => setSeed(Math.random() * 999_999)));
  const withDensity = (density: number): LevelData => ({ ...current(), vegetation: { ...current().vegetation, density } });
  const density = sliderField('Plantes', { min: 0, max: 1, step: 0.05 }, () => {}, (value) => commit(withDensity(value)));
  find('#terrain').append(terrain.element, seed.element, density.element);

  const lighting = choiceField('Ambiance', LIGHTING_PRESETS, (preset) => {
    const { hdri } = current().lighting;
    commit({ ...current(), lighting: hdri === undefined ? { preset } : { preset, hdri } });
  });
  const withSun = (change: Partial<LevelData['lighting']>): LevelData => ({ ...current(), lighting: { ...current().lighting, ...change } });
  const elevation = sliderField('Hauteur soleil', { min: 1, max: 90, step: 1, unit: '°' },
    (sunElevation) => preview(withSun({ sunElevation })), (sunElevation) => commit(withSun({ sunElevation })));
  const azimuth = sliderField('Direction', { min: -180, max: 180, step: 1, unit: '°' },
    (sunAzimuth) => preview(withSun({ sunAzimuth })), (sunAzimuth) => commit(withSun({ sunAzimuth })));
  find('#lighting').append(lighting.element, elevation.element, azimuth.element);

  let shownItem: ItemRef | null = null;
  let refreshSelection: (level: LevelData) => void = () => {};

  /** Reconstruit la fiche de la sélection : ses champs dépendent de ce qui est sélectionné. */
  const buildSelection = (item: ItemRef | null) => {
    shownItem = item;
    const title = document.createElement('h2');
    if (!item) {
      const hint = document.createElement('p');
      hint.className = 'hint';
      title.textContent = 'Sélection';
      hint.textContent = 'Clique un objet dans la vue ou dans la liste.';
      selection.replaceChildren(title, hint);
      refreshSelection = () => {};
      return;
    }
    const { kind, id } = item;
    title.textContent = kind === 'spawn' ? NAMES.spawn : `${NAMES[kind]} « ${id} »`;
    const rows: HTMLElement[] = [];
    const readers: ((level: LevelData) => void)[] = [];
    const add = <T>(field: FieldRow<T>, read: (level: LevelData) => T | undefined) => {
      rows.push(field.element);
      readers.push((level) => {
        const value = read(level);
        if (value !== undefined) field.show(value);
      });
    };
    const move = (change: Partial<Placement>) => {
      const placement = placementOf(current(), item);
      if (placement) commit(movePlacement(current(), item, { ...placement, ...change }));
    };

    if (kind === 'object') {
      add(textField('Étiquette', (tag) => commit(updateObject(current(), id, { tag }))), (level) => findObject(level, id)?.tag ?? '');
    }
    if (kind === 'trigger') {
      add(textField('Étiquette', (tag) => commit(updateTrigger(current(), id, { tag }))), (level) => findTrigger(level, id)?.tag ?? '');
      add(choiceField('Forme', { box: { label: 'Boîte' }, cylinder: { label: 'Cylindre' } }, (shape) => commit(updateTrigger(current(), id, { shape }))),
        (level) => findTrigger(level, id)?.shape);
    }
    if (kind === 'zone') {
      add(numberField('Position', ['x', 'z'], 0.5, ([x, z]) => move({ position: [x!, 0, z!] })), (level) => findZone(level, id)?.position);
      add(numberField('Rayon', [''], 1, ([radius]) => move({ scale: [radius!, 1, radius!] })), (level) => {
        const zone = findZone(level, id);
        return zone && [zone.radius];
      });
      add(sliderField('Densité', { min: 0, max: 3, step: 0.1 }, () => {}, (value) => commit(updateZone(current(), id, { density: value }))),
        (level) => findZone(level, id)?.density);
    } else {
      add(numberField('Position', AXES, 0.1, (position) => move({ position: position as unknown as Vec3 })), (level) => placementOf(level, item)?.position);
    }
    if (kind === 'object') {
      add(numberField('Rotation', AXES, 5, (rotation) => move({ rotation: rotation as unknown as Vec3 })), (level) => placementOf(level, item)?.rotation);
      add(numberField('Échelle', AXES, 0.1, (scale) => move({ scale: scale as unknown as Vec3 })), (level) => placementOf(level, item)?.scale);
      const colliders: Readonly<Record<NonNullable<LevelObjectData['collider']>, { label: string }>> = {
        auto: { label: 'Automatique' }, box: { label: 'Boîte' }, capsule: { label: 'Capsule' }, none: { label: 'Aucun (visuel)' },
      };
      add(choiceField('Collider', colliders, (collider) => commit(updateObject(current(), id, { collider }))), (level) => findObject(level, id)?.collider ?? 'auto');
      // 0 kg veut dire « ne bouge pas » : une seule case à lire et à remplir.
      add(numberField('Masse (kg)', [''], 5, ([mass]) => commit(updateObject(current(), id, { mass: mass! > 0 ? Math.max(0.1, Math.min(100_000, mass!)) : undefined }))),
        (level) => [findObject(level, id)?.mass ?? 0]);
      const hint = document.createElement('p');
      hint.className = 'hint';
      hint.textContent = '0 kg : décor fixe. Au-delà : objet mobile.';
      rows.push(hint);
    }
    if (kind === 'trigger' || kind === 'spawn') {
      add(numberField('Direction (°)', [''], 5, ([heading]) => move({ rotation: [0, heading!, 0] })), (level) => [placementOf(level, item)?.rotation[1] ?? 0]);
    }
    if (kind === 'trigger') {
      add(numberField('Taille (m)', AXES, 0.5, (size) => move({ scale: size as unknown as Vec3 })), (level) => findTrigger(level, id)?.size);
    }
    if (kind !== 'spawn') {
      const buttons = document.createElement('div');
      buttons.className = 'add';
      buttons.style.marginTop = '8px';
      buttons.append(createButton('Dupliquer', actions.duplicate), createButton('Supprimer', actions.remove));
      rows.push(buttons);
    }
    selection.replaceChildren(title, ...rows);
    refreshSelection = (level) => readers.forEach((read) => read(level));
  };
  buildSelection(null);

  return {
    refresh(level: LevelData, selected: ItemRef | null): void {
      const { sunElevation, sunAzimuth } = lightingSettings(level);
      terrain.show(level.terrain.preset);
      seed.show([level.terrain.seed]);
      density.show(level.vegetation.density);
      lighting.show(level.lighting.preset);
      elevation.show(sunElevation);
      azimuth.show(sunAzimuth);
      if (!isSameItem(selected, shownItem)) buildSelection(selected);
      refreshSelection(level);

      const former = items.scrollTop;
      items.replaceChildren(
        ...listItems(level).map((item) => {
          const button = createButton(item.kind === 'spawn' ? 'Départ' : item.id, () => actions.select(item));
          const kind = document.createElement('small');
          kind.textContent = item.kind === 'spawn' ? '' : KINDS[item.kind];
          button.append(kind);
          button.setAttribute('aria-current', String(isSameItem(item, selected)));
          return button;
        }),
      );
      items.scrollTop = former;
    },
  };
}
