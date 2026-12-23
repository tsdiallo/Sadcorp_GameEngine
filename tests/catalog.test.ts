import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { afterEach, describe, expect, it } from 'vitest';
import { countValues, filterCatalog, type CatalogAsset } from '../engine/assets/catalog.ts';
import { assetLibrary, listAssets } from '../tools/asset-library-plugin.ts';
import { inspectAsset } from '../tools/inspect-asset.ts';

const fromRoot = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const ASSETS = fromRoot('assets');
const SAMPLES = fromRoot('tools/samples/assets');
const DEMO_PUBLIC = fromRoot('games/sandbox-demo/public');
const BARREL = './assets/library/scrapyard/rusty-barrel.glb';

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe('catalogue', () => {
  const read = (folder: string) => (JSON.parse(readFileSync(join(folder, 'catalog.json'), 'utf8')) as { assets: CatalogAsset[] }).assets;

  it.each([
    ['assets/catalog.json', ASSETS, ['demo/crate', 'demo/rally-car']],
    ["la bibliothèque d'exemple", SAMPLES, ['scrapyard/barrel-lamp', 'scrapyard/curved-pipe', 'scrapyard/printed-case', 'scrapyard/rusty-barrel']],
  ])('%s dit vrai sur ses fichiers', async (_name, folder, ids) => {
    const assets = read(folder).filter(({ id }) => ids.includes(id));
    expect(assets.map(({ id }) => id)).toEqual(ids);
    for (const { glb, thumbnail, triangles, bytes, bbox } of assets) {
      const file = join(glb.includes('/library/') ? join(folder, '..') : DEMO_PUBLIC, glb);
      const content = readFileSync(file);
      const report = await inspectAsset(file, content);
      expect(report.status).toBe('ok');
      expect({ triangles, bytes, bbox }).toEqual({ triangles: report.triangles, bytes: report.sizeBytes, bbox: report.bbox });
      const picture = readFileSync(join(folder, '..', thumbnail!));
      expect([picture.readUInt32BE(16), picture.readUInt32BE(20)]).toEqual([256, 256]);
    }
  });

  it('se filtre par texte, catégorie et tag, sans tenir compte des accents', () => {
    const asset = (id: string, category: string, tags: string[]): CatalogAsset => ({ id, name: id, library: 'x', category, tags, glb: `./assets/${id}.glb` });
    const assets = [asset('Tôle rouillée', 'Scrapyard', ['métal']), asset('Tuyau', 'Industrial', ['métal', 'tube']), asset('Caisse', 'Scrapyard', [])];
    const names = (filter: Parameters<typeof filterCatalog>[1]) => filterCatalog(assets, filter).map(({ name }) => name);
    expect(names({})).toHaveLength(3);
    expect(names({ text: 'ROUILLEE  tole' })).toEqual(['Tôle rouillée']);
    expect(names({ category: 'Scrapyard' })).toEqual(['Tôle rouillée', 'Caisse']);
    expect(names({ category: 'Scrapyard', tag: 'métal' })).toEqual(['Tôle rouillée']);
    expect(names({ text: 'metal', tag: 'tube' })).toEqual(['Tuyau']);
    expect(countValues(assets.map(({ category }) => category))).toEqual([['Industrial', 1], ['Scrapyard', 2]]);
  });

  it('montre aussi les .glb du jeu absents du catalogue, et cache les modèles sans fichier', () => {
    expect(listAssets(SAMPLES, DEMO_PUBLIC).map(({ id }) => id)).toEqual([...read(SAMPLES).map(({ id }) => id), 'jeu/assets/crate.glb', 'jeu/assets/rally-car.glb']);
    expect(listAssets(ASSETS, SAMPLES).filter(({ library }) => library === 'demo')).toEqual([]);
    expect(listAssets(fromRoot('absent'), DEMO_PUBLIC)).toHaveLength(2);
  });
});

describe('build du jeu', () => {
  const buildGame = async (assets: string[], code = '') => {
    const root = mkdtempSync(join(tmpdir(), 'library-'));
    folders.push(root);
    mkdirSync(join(root, 'public'));
    writeFileSync(join(root, 'index.html'), '<script type="module" src="/main.js"></script>');
    writeFileSync(join(root, 'main.js'), `console.log(${JSON.stringify(code)});`);
    writeFileSync(join(root, 'public', 'level.json'), JSON.stringify({ objects: assets.map((asset) => ({ asset })) }));
    const warnings: string[] = [];
    await build({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [assetLibrary(SAMPLES), { name: 'warnings', onLog: (_level, log) => void warnings.push(log.message) }],
    });
    const files = readdirSync(join(root, 'dist'), { recursive: true, encoding: 'utf8' }).map((path) => path.replaceAll('\\', '/'));
    return { files: files.filter((path) => path.startsWith('assets/library/') && path.includes('.')), warnings };
  };

  it('ne livre que les modèles posés dans le niveau ou cités dans le code', async () => {
    expect((await buildGame([])).files).toEqual([]);
    expect((await buildGame([BARREL, BARREL], './assets/library/scrapyard/curved-pipe.glb')).files.sort()).toEqual([
      'assets/library/scrapyard/curved-pipe.glb',
      'assets/library/scrapyard/rusty-barrel.glb',
    ]);
  });

  it('refuse un niveau dont un modèle manque', async () => {
    await expect(buildGame(['./assets/library/scrapyard/absent.glb'])).rejects.toThrow(/level\.json utilise .*absent\.glb/);
  });
});
