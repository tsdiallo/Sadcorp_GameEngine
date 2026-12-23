import { countValues, filterCatalog, type CatalogAsset } from '../assets/catalog.ts';

const number = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });

function describe({ name, library, license, category, tags, triangles, bytes, glb }: CatalogAsset): string {
  const size = triangles === undefined ? [] : [`${number.format(triangles)} triangles`];
  const weight = bytes === undefined ? [] : [`${number.format(bytes / 1e6)} Mo`];
  return [name, [category, ...tags].join(', '), [...size, ...weight].join(' · '), [library, license].filter(Boolean).join(' · '), glb].filter(Boolean).join('\n');
}

/**
 * Galerie de vignettes avec recherche et filtres, pour les outils. La page fournit le style, d'après les classes
 * `gallery-filters`, `gallery-count` et `gallery-list`. Un clic sur une vignette appelle `onPick`.
 */
export function createAssetGallery(parent: HTMLElement, assets: readonly CatalogAsset[], onPick: (asset: CatalogAsset) => void): void {
  const search = Object.assign(document.createElement('input'), { type: 'search', placeholder: 'Rechercher…' });
  search.setAttribute('aria-label', 'Rechercher un modèle');

  const chooser = (label: string, all: string, values: readonly string[]) => {
    const select = document.createElement('select');
    select.setAttribute('aria-label', label);
    select.append(new Option(all, ''), ...countValues(values).map(([value, count]) => new Option(`${value} (${count})`, value)));
    return select;
  };
  const category = chooser('Catégorie', 'Toutes les catégories', assets.map((asset) => asset.category));
  const tag = chooser('Tag', 'Tous les tags', assets.flatMap((asset) => asset.tags));

  const filters = document.createElement('div');
  filters.className = 'gallery-filters';
  filters.append(search, category, tag);
  const count = document.createElement('p');
  count.className = 'gallery-count';
  count.setAttribute('role', 'status');
  const list = document.createElement('div');
  list.className = 'gallery-list';

  const cards = new Map(
    assets.map((asset) => {
      const card = document.createElement('button');
      card.type = 'button';
      card.title = describe(asset);
      card.dataset.asset = asset.id;
      const picture = document.createElement(asset.thumbnail ? 'img' : 'span');
      picture.className = 'gallery-picture';
      // Une bibliothèque compte des centaines de vignettes : seules les visibles sont chargées.
      if (picture instanceof HTMLImageElement) Object.assign(picture, { loading: 'lazy', alt: '', src: asset.thumbnail });
      const caption = document.createElement('span');
      caption.textContent = asset.name;
      card.append(picture, caption);
      card.addEventListener('click', () => onPick(asset));
      return [asset.id, card];
    }),
  );
  list.append(...cards.values());

  const refresh = () => {
    const shown = new Set(filterCatalog(assets, { text: search.value, category: category.value, tag: tag.value }).map(({ id }) => id));
    for (const [id, card] of cards) card.hidden = !shown.has(id);
    count.textContent =
      shown.size === 0 ? 'Aucun modèle ne correspond.' : `${shown.size} modèle${shown.size > 1 ? 's' : ''}${shown.size < assets.length ? ` sur ${assets.length}` : ''}`;
  };
  for (const field of [search, category, tag]) field.addEventListener('input', refresh);
  refresh();
  parent.append(filters, count, list);
}
