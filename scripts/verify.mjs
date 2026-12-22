/**
 * Vérifie le build dans un vrai navigateur headless et produit des captures PNG.
 * À lancer via `npm run verify`, qui construit d'abord dist/.
 *
 * WebGPU est émulé par le processeur (SwiftShader) pour un résultat identique sur toutes
 * les machines : le FPS affiché ici ne dit rien des performances sur un vrai GPU.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { openInStudio, photograph, renderContactSheet, startStudioServer } from './contact-sheet.mjs';
import { assert, WEBGPU_ARGS } from './lib.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const GAME = process.env.GAME ?? 'sandbox-demo';
const OUT = join(ROOT, 'artifacts', 'verify');
const DEMO_ASSET = join(ROOT, 'games', 'sandbox-demo', 'public', 'assets', 'crate.glb');
const STEP_MS = 1000 / 60;

/** Ouvre une page dans un profil neuf et échoue à la moindre erreur console, page ou réseau. */
async function scenario(name, { initScript, ...options }, run) {
  const log = [`\n▶ ${name}`];
  const profile = mkdtempSync(join(tmpdir(), 'verify-'));
  const context = await chromium.launchPersistentContext(profile, {
    args: WEBGPU_ARGS,
    viewport: { width: 960, height: 540 },
    ...options,
  });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(`console : ${message.text()}`);
      if (message.type() === 'warning') log.push(`  ! avertissement : ${message.text()}`);
    });
    page.on('pageerror', (error) => errors.push(`page : ${error.message}`));
    page.on('requestfailed', (request) => errors.push(`réseau : ${request.url()}`));
    page.on('response', (response) => {
      if (response.status() >= 400) errors.push(`HTTP ${response.status()} : ${response.url()}`);
    });
    if (initScript) await page.addInitScript(initScript);

    let failure;
    const details = await run(page, context).catch((error) => {
      failure = error;
    });
    if (failure || errors.length) {
      const reasons = [failure?.message, ...errors].filter(Boolean);
      throw new Error(`${name}\n    ${reasons.join('\n    ')}`);
    }
    log.push(...details.map((detail) => `  ✓ ${detail}`), '  ✓ 0 erreur console / page / réseau');
    console.log(log.join('\n'));
  } finally {
    await context.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function openGame(page, url, query = '') {
  await page.goto(`${url}?debug${query}`);
  await page
    .waitForFunction(() => (window.__ENGINE__?.stats.steps ?? 0) > 30, null, { timeout: 20_000 })
    .catch(async () => {
      const text = await page.locator('#app').innerText();
      throw new Error(`Le jeu n'a pas démarré. Contenu affiché : ${text}`);
    });
}

/** Mesure la cadence sur l'horloge du navigateur et contrôle qu'aucun temps ne disparaît. */
async function measureSimulation(page, durationMs = 3000) {
  const sample = await page.evaluate(
    (duration) =>
      new Promise((done) => {
        const read = (now) => ({ now, ...window.__ENGINE__.stats });
        let start;
        let frames = 0;
        const tick = (now) => {
          start ??= read(now);
          if (now - start.now < duration) {
            frames += 1;
            requestAnimationFrame(tick);
            return;
          }
          const end = read(now);
          done({
            elapsed: end.now - start.now,
            steps: end.steps - start.steps,
            dropped: end.droppedMs - start.droppedMs,
            frames,
          });
        };
        requestAnimationFrame(tick);
      }),
    durationMs,
  );
  const hz = (sample.steps * 1000) / (sample.elapsed - sample.dropped);
  const fps = (sample.frames * 1000) / sample.elapsed;
  assert(Math.abs(hz - 60) <= 2, `Simulation à ${hz.toFixed(1)} Hz au lieu de 60`);
  assert(
    sample.dropped < sample.elapsed * 0.1,
    `${sample.dropped.toFixed(0)} ms perdues par le clamp : machine trop lente pour conclure`,
  );
  assert(sample.steps * STEP_MS > sample.elapsed * 0.85, 'Simulation en retard sur le temps réel');
  return `simulation à ${hz.toFixed(1)} Hz pour un rendu à ${fps.toFixed(0)} FPS`;
}

/** Décode un PNG dans la page et retourne des statistiques sur ses pixels. */
function comparePixels(page, first, second) {
  return page.evaluate(
    async (images) => {
      const [a, b] = await Promise.all(
        images.map(async (base64) => {
          const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
          const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
          const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
          const context2d = canvas.getContext('2d');
          context2d.drawImage(bitmap, 0, 0);
          return context2d.getImageData(0, 0, bitmap.width, bitmap.height).data;
        }),
      );
      const colors = new Set();
      let changed = 0;
      for (let i = 0; i < a.length; i += 4) {
        colors.add((a[i] << 16) | (a[i + 1] << 8) | a[i + 2]);
        const delta = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
        if (delta > 30) changed += 1;
      }
      return { colors: colors.size, changedRatio: changed / (a.length / 4) };
    },
    [first.toString('base64'), second.toString('base64')],
  );
}

async function assertAllDifferent(page, images, minRatio, label) {
  for (const [i, first] of images.entries()) {
    for (const second of images.slice(i + 1)) {
      const { changedRatio } = await comparePixels(page, first, second);
      assert(changedRatio > minRatio, `Deux ${label} donnent la même image`);
    }
  }
}

mkdirSync(OUT, { recursive: true });
const captures = [];
const capture = (suffix) => {
  const path = join(OUT, `${GAME}${suffix}.png`);
  captures.push(relative(ROOT, path));
  return path;
};

const server = await preview({ root: ROOT, configFile: join(ROOT, 'vite.config.ts'), logLevel: 'warn' });
let studioServer;
let serverClosed = false;
const closeServer = async () => {
  if (serverClosed) return;
  serverClosed = true;
  await server.close();
};

try {
  const url = server.resolvedUrls.local[0];
  studioServer = await startStudioServer();

  await scenario('Jeu avec WebGPU', {}, async (page) => {
    await openGame(page, url);
    const details = [await measureSimulation(page)];

    const first = await page.screenshot({ path: capture('') });
    await page.waitForTimeout(500);
    const { colors, changedRatio } = await comparePixels(page, first, await page.screenshot());
    assert(colors > 200, `Image presque unie (${colors} couleurs) : la scène n'est pas rendue`);
    assert(changedRatio > 0.005, "L'image ne change pas : la scène n'est pas animée");
    details.push(`scène rendue (${colors} couleurs) et animée`);

    const { tier, counter } = await page.evaluate(() => ({
      tier: window.__ENGINE__.quality.tier,
      counter: document.querySelector('#app output')?.textContent ?? '',
    }));
    assert(/^\d+ FPS/.test(counter), `Compteur FPS inattendu : « ${counter} »`);
    details.push(`palier « ${tier} », compteur « ${counter} »`);
    return details;
  });

  await scenario(
    'Rendu bridé à 20 FPS',
    {
      initScript: () => {
        const native = window.requestAnimationFrame.bind(window);
        window.requestAnimationFrame = (callback) => setTimeout(() => native(callback), 40);
      },
    },
    async (page) => {
      await openGame(page, url);
      return [await measureSimulation(page)];
    },
  );

  const highTier = () => scenario(
    'Palier « high » sur un écran de densité 3',
    { viewport: { width: 480, height: 270 }, deviceScaleFactor: 3 },
    async (page) => {
      await openGame(page, url, '&quality=high');
      const { colors } = await comparePixels(
        page,
        ...Array(2).fill(await page.screenshot({ path: capture('-high') })),
      );
      assert(colors > 200, `Image presque unie (${colors} couleurs) : la scène n'est pas rendue`);
      const width = await page.locator('canvas').evaluate((canvas) => canvas.width);
      assert(width === 960, `Largeur de rendu ${width} px au lieu de 960 : plafond DPR non respecté`);
      return [`scène rendue avec ombres et antialiasing (${colors} couleurs)`, 'densité plafonnée à 2'];
    },
  );

  const deviceLoss = () => scenario(
    'Perte du GPU en cours de jeu',
    {
      initScript: () => {
        const native = GPUAdapter.prototype.requestDevice;
        GPUAdapter.prototype.requestDevice = async function (descriptor) {
          window.__device = await native.call(this, descriptor);
          return window.__device;
        };
      },
    },
    async (page) => {
      await openGame(page, url);
      await page.evaluate(() => window.__device.destroy());
      const title = await page.getByRole('alert').getByRole('heading').innerText({ timeout: 5000 });
      assert(title === 'Affichage interrompu', `Titre inattendu : « ${title} »`);
      return [`message affiché : « ${title} »`];
    },
  );

  const unsupported = [
    ['-sans-webgpu', 'Navigateur sans WebGPU', () => delete Navigator.prototype.gpu],
    [
      '-sans-gpu',
      'WebGPU présent mais aucun GPU compatible',
      () => {
        GPU.prototype.requestAdapter = async () => null;
      },
    ],
  ].map(([suffix, label, initScript]) => () =>
    scenario(label, { initScript }, async (page) => {
      await page.goto(url);
      const notice = page.getByRole('alert');
      await notice.waitFor({ timeout: 10_000 });
      const title = await notice.getByRole('heading').innerText();
      assert(title === 'WebGPU indisponible', `Titre inattendu : « ${title} »`);
      assert((await page.locator('canvas').count()) === 0, 'Un canvas est affiché malgré tout');
      await page.screenshot({ path: capture(suffix) });
      return [`message affiché : « ${title} »`];
    }),
  );

  const studio = () => scenario('Chambre Noire et planche-contact', {}, async (page) => {
    const report = JSON.parse(
      execFileSync(process.execPath, [join(ROOT, 'scripts', 'check-asset.mjs'), DEMO_ASSET], { encoding: 'utf8' }),
    );
    assert(report.status === 'ok', `Asset de démonstration « ${report.status} » au lieu de « ok »`);

    const info = await openInStudio(page, studioServer.url, DEMO_ASSET);
    await page.getByRole('button', { name: 'Face', exact: true }).click();
    const shots = [];
    for (const name of ['Studio neutre', 'Soleil rasant doré', 'Midi extérieur net']) {
      const button = page.getByRole('button', { name });
      await button.click();
      assert((await button.getAttribute('aria-pressed')) === 'true', `Éclairage « ${name} » non activé`);
      shots.push(await photograph(page));
    }
    await assertAllDifferent(page, shots, 0.2, 'éclairages');

    await page.getByRole('button', { name: 'Collider' }).click();
    const withCollider = await photograph(page);
    await assertAllDifferent(page, [shots[2], withCollider], 0.001, 'affichages avec et sans collider');
    await page.getByRole('button', { name: 'Collider' }).click();

    await page.locator('#file').setInputFiles({
      name: 'faux.glb',
      mimeType: 'model/gltf-binary',
      buffer: Buffer.from('ceci n’est pas un modèle 3D'),
    });
    await page.locator('#info[data-state=error]').waitFor({ timeout: 5000 });

    const tiles = await renderContactSheet(page, report, capture('-planche-contact'));
    assert(tiles.length === 6, `${tiles.length} vues au lieu de 6`);
    await assertAllDifferent(page, tiles.map(({ image }) => image), 0.01, 'vues de la planche');
    return [
      `check-asset : ${report.status}, ${report.triangles} triangles, ${report.sizeMb} Mo`,
      `asset chargé : ${info}`,
      '3 éclairages distincts, collider affichable, fichier invalide refusé proprement',
      'planche-contact de 6 vues distinctes',
    ];
  });

  /** Lance des scénarios ensemble : réservé à ceux qui ne mesurent pas de cadence. */
  const together = async (runs) => {
    const results = await Promise.allSettled(runs.map((run) => run()));
    const failures = results.flatMap((result) => (result.status === 'rejected' ? [result.reason.message] : []));
    if (failures.length) throw new Error(failures.join('\n  '));
  };
  await together([highTier, deviceLoss, ...unsupported]);

  // En dernier : ce scénario arrête le serveur pour prouver le fonctionnement hors ligne.
  // Chromium complet obligatoire : le « headless shell » par défaut ne signale jamais aucun
  // problème d'installation, même sans manifest.
  const pwaOptions = {
    channel: 'chromium',
    initScript: () => {
      window.addEventListener('beforeinstallprompt', () => {
        window.__installOffered = true;
      });
    },
  };
  const pwa = () => scenario('Installation PWA et hors ligne', pwaOptions, async (page, context) => {
    await openGame(page, url);
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, {
      timeout: 10_000,
    });
    const cdp = await context.newCDPSession(page);
    const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
    assert(
      installabilityErrors.length === 0,
      `PWA non installable : ${installabilityErrors.map((error) => error.errorId).join(', ')}`,
    );
    await page
      .waitForFunction(() => window.__installOffered === true, null, { timeout: 10_000 })
      .catch(() => {
        throw new Error("Le navigateur n'a pas proposé l'installation");
      });
    await closeServer();
    await openGame(page, url);
    return ["installation proposée par le navigateur (beforeinstallprompt)", 'le jeu redémarre serveur coupé'];
  });
  await together([pwa, studio]);

  console.log(`\n✓ Vérification réussie\n  Captures :\n    ${captures.join('\n    ')}`);
} catch (error) {
  console.error(`\n✗ Échec : ${error.message}`);
  process.exitCode = 1;
} finally {
  await closeServer();
  await studioServer?.close();
}
