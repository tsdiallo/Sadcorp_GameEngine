/**
 * Joue `/?auto=1` dans un navigateur, capture l'image finale et relève les métriques.
 *
 *   npm run autoplay            sans GPU, comme en intégration continue : le FPS n'a pas de valeur
 *   npm run autoplay -- --gpu   sur le vrai GPU de la machine, dans une fenêtre visible
 *
 * Résultats dans artifacts/autoplay/ : deux PNG et metrics.json.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { assert, WEBGPU_ARGS } from './lib.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

export const AUTOPLAY_SCREENS = {
  desktop: { viewport: { width: 1280, height: 800 } },
  mobile: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

/** Attend la fin de la séquence et retourne son résumé. */
export async function readAutoplay(page, timeout = 90_000) {
  await page.waitForFunction(() => window.__AUTOPLAY__?.done === true, null, { timeout });
  return page.evaluate(() => window.__AUTOPLAY__);
}

/** Ouvre le jeu en pilote automatique dans un profil neuf. Échoue à la moindre erreur. */
export async function runAutoplay(browser, url, screen, path, query = '') {
  const context = await browser.newContext(screen);
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${url}?auto=1${query}`);
    const summary = await readAutoplay(page);
    await page.screenshot({ path });
    assert(errors.length === 0 && summary.consoleErrors === 0, `Erreurs en pilote automatique : ${errors.join(' ; ')}`);
    return summary;
  } finally {
    await context.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const onGpu = process.argv.includes('--gpu');
  const out = join(ROOT, 'artifacts', 'autoplay');
  mkdirSync(out, { recursive: true });
  const server = await preview({ root: ROOT, configFile: join(ROOT, 'vite.config.ts'), logLevel: 'warn' });
  const browser = await chromium.launch(onGpu ? { headless: false } : { args: WEBGPU_ARGS });
  try {
    const metrics = { gpu: onGpu };
    // L'un après l'autre : deux rendus simultanés fausseraient les FPS.
    for (const [name, screen] of Object.entries(AUTOPLAY_SCREENS)) {
      const path = join(out, `${name}.png`);
      metrics[name] = await runAutoplay(browser, server.resolvedUrls.local[0], screen, path);
      console.log(`${name} : ${JSON.stringify(metrics[name])}\n  ${relative(ROOT, path)}`);
    }
    writeFileSync(join(out, 'metrics.json'), `${JSON.stringify(metrics, null, 2)}\n`);
  } finally {
    await browser.close();
    await server.close();
  }
}
