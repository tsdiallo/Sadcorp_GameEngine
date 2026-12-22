/**
 * Vérifie le build dans un vrai navigateur headless et produit des captures PNG.
 * À lancer via `npm run verify`, qui construit d'abord dist/.
 *
 * WebGPU est émulé par le processeur (SwiftShader) pour un résultat identique sur toutes
 * les machines : le FPS affiché ici ne dit rien des performances sur un vrai GPU.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { preview } from 'vite';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const GAME = process.env.GAME ?? 'sandbox-demo';
const OUT = join(ROOT, 'artifacts', 'verify');
const WEBGPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--use-webgpu-adapter=swiftshader',
  // Sous Linux sans GPU, Chromium perd le device au premier affichage si Vulkan n'est pas actif partout.
  ...(process.platform === 'linux'
    ? ['--enable-features=Vulkan', '--use-angle=vulkan', '--use-vulkan=swiftshader']
    : []),
];
const STEP_MS = 1000 / 60;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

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

mkdirSync(OUT, { recursive: true });
const captures = [];
const capture = (suffix) => {
  const path = join(OUT, `${GAME}${suffix}.png`);
  captures.push(relative(ROOT, path));
  return path;
};

const server = await preview({ root: ROOT, configFile: join(ROOT, 'vite.config.ts'), logLevel: 'warn' });
let serverClosed = false;
const closeServer = async () => {
  if (serverClosed) return;
  serverClosed = true;
  await server.close();
};

try {
  const url = server.resolvedUrls.local[0];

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

  // Sans mesure de cadence, ces scénarios peuvent partager le processeur.
  const results = await Promise.allSettled([highTier, deviceLoss, ...unsupported].map((run) => run()));
  const failures = results.flatMap((result) => (result.status === 'rejected' ? [result.reason.message] : []));
  if (failures.length) throw new Error(failures.join('\n  '));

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
  await scenario('Installation PWA et hors ligne', pwaOptions, async (page, context) => {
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

  console.log(`\n✓ Vérification réussie\n  Captures :\n    ${captures.join('\n    ')}`);
} catch (error) {
  console.error(`\n✗ Échec : ${error.message}`);
  process.exitCode = 1;
} finally {
  await closeServer();
}
