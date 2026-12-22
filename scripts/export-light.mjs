/**
 * Relève la lumière du moteur (soleil et ciel) pour `tools/bake_cycles.py`.
 *
 *   npm run export-light                               refait les préréglages de tools/lights/
 *   npm run export-light -- games/<jeu>/public/level.json   lumière exacte d'un niveau, photo du ciel comprise,
 *                                                      dans artifacts/lights/<jeu>.json
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { LIGHTINGS, startStudioServer, waitForStudio } from './contact-sheet.mjs';
import { devFileUrl, WEBGPU_ARGS } from './lib.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const LEVEL_PRESETS = ['soleil-rasant', 'midi', 'couvert', 'crepuscule'];

const file = process.argv[2];
const server = await startStudioServer();
let browser;
try {
  browser = await chromium.launch({ args: WEBGPU_ARGS });
  const page = await browser.newPage({ viewport: { width: 320, height: 180 } });
  await waitForStudio(page, server.url);
  const save = (path, light) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(light)}\n`);
    console.log(`✓ ${relative(process.cwd(), path)}`);
  };
  const ofLevel = (level, base) => page.evaluate(([data, from]) => window.__STUDIO__.captureLevelLight(data, from), [level, base]);

  if (file) {
    const path = resolve(file);
    const level = JSON.parse(readFileSync(path, 'utf8'));
    // Hors de public/ : ce fichier ne sert qu'au bake, les joueurs n'ont pas à le télécharger.
    const name = relative(join(ROOT, 'games'), path).match(/^([^.\\/]+)[\\/]/)?.[1] ?? basename(path, '.json');
    save(join(ROOT, 'artifacts', 'lights', `${name}.json`), await ofLevel(level, devFileUrl(path)));
  } else {
    const folder = join(ROOT, 'tools', 'lights');
    for (const id of Object.keys(LIGHTINGS)) {
      save(join(folder, `${id}.json`), await page.evaluate((lighting) => {
        window.__STUDIO__.setLighting(lighting);
        return window.__STUDIO__.captureLight();
      }, id));
    }
    for (const preset of LEVEL_PRESETS) {
      save(join(folder, `${preset}.json`), await ofLevel({ terrain: { preset: 'plaine', seed: 1 }, lighting: { preset } }, server.gameUrl));
    }
  }
} catch (error) {
  console.error(`✗ ${error.message}`);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await server.close();
}
