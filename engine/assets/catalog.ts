import type { Point3 } from './collider.ts';

/** Modèle du catalogue commun (`assets/catalog.json`), rempli par `npm run import-library`. */
export interface CatalogAsset {
  /** Unique, de la forme `<bibliothèque>/<nom>`. */
  readonly id: string;
  readonly name: string;
  readonly library: string;
  /** Identifiant SPDX, comme « CC0-1.0 ». Absent si le fichier n'est pas au catalogue. */
  readonly license?: string;
  readonly category: string;
  readonly tags: readonly string[];
  /** Adresse à écrire telle quelle dans `level.json`. */
  readonly glb: string;
  readonly thumbnail?: string;
  /** Mesures de `npm run check-asset`. */
  readonly triangles?: number;
  readonly bytes?: number;
  readonly bbox?: { readonly min: Point3; readonly max: Point3 };
}

export interface CatalogFilter {
  readonly text?: string;
  readonly category?: string;
  readonly tag?: string;
}

/** Sans accents ni majuscules : « Tôle » se trouve en tapant « tole ». */
const plain = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Garde les modèles qui répondent à tous les critères. Chaque mot du texte doit se trouver quelque part. */
export function filterCatalog(assets: readonly CatalogAsset[], { text = '', category, tag }: CatalogFilter): CatalogAsset[] {
  const words = plain(text).split(/\s+/).filter(Boolean);
  return assets.filter((asset) => {
    if (category && asset.category !== category) return false;
    if (tag && !asset.tags.includes(tag)) return false;
    const searched = plain([asset.name, asset.library, asset.category, ...asset.tags, asset.glb].join(' '));
    return words.every((word) => searched.includes(word));
  });
}

/** Valeurs présentes et leur nombre, par ordre alphabétique. */
export function countValues(values: readonly string[]): [value: string, count: number][] {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort(([a], [b]) => a.localeCompare(b, 'fr'));
}

/** Modèles utilisables par le jeu lancé. Servi en développement seulement, par `tools/asset-library-plugin.ts`. */
export async function readCatalog(): Promise<CatalogAsset[]> {
  const response = await fetch('/asset-catalog.json');
  if (!response.ok) throw new Error(`Catalogue d'assets illisible : ${await response.text()}`);
  return (await response.json()) as CatalogAsset[];
}
