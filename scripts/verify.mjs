/**
 * Vérifie le build dans un vrai navigateur headless et produit des captures PNG.
 * À lancer via `npm run verify`, qui construit d'abord dist/.
 *
 * WebGPU est émulé par le processeur (SwiftShader) pour un résultat identique sur toutes
 * les machines : le FPS affiché ici ne dit rien des performances sur un vrai GPU.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { openInStudio, photograph, renderContactSheet, startStudioServer } from './contact-sheet.mjs';
import { assert, WEBGPU_ARGS } from './lib.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const GAME = process.env.GAME ?? 'sandbox-demo';
/** Les essais de physique, commandes et réglages s'appuient sur le contenu de la démo. */
const IS_DEMO = GAME === 'sandbox-demo';
const OUT = join(ROOT, 'artifacts', 'verify');
const DEMO_ASSET = join(ROOT, 'games', 'sandbox-demo', 'public', 'assets', 'crate.glb');
const STEP_MS = 1000 / 60;
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };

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

/** Attend un nombre de pas simulés : indépendant de la vitesse de la machine. */
async function waitSteps(page, count) {
  await page.evaluate(
    (steps) =>
      new Promise((done) => {
        const end = window.__ENGINE__.stats.steps + steps;
        const tick = () => (window.__ENGINE__.stats.steps >= end ? done() : requestAnimationFrame(tick));
        tick();
      }),
    count,
  );
}

const press = (page, action) => page.evaluate((name) => window.__SANDBOX__.input.press(name), action);
const playerPosition = (page) =>
  page.evaluate(() => {
    const { x, y, z } = window.__SANDBOX__.player.body.position;
    return { x, y, z };
  });

/** Trajectoire de la caisse lâchée au démarrage : x, y, z à chaque pas. */
async function readTrajectory(page) {
  await page.waitForFunction(() => window.__SANDBOX__.trace.length >= 540, null, { timeout: 20_000 });
  return page.evaluate(() => window.__SANDBOX__.trace);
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
// Dans le dépôt, pour que Vite y trouve node_modules.
const GAME_COPY = mkdtempSync(join(ROOT, 'artifacts', 'game-copy-'));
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
  // Copie jetable : tester le rechargement à chaud ne doit jamais modifier le vrai config.json.
  cpSync(join(ROOT, 'games', GAME), GAME_COPY, { recursive: true });
  studioServer = await startStudioServer(GAME_COPY);

  let trajectory;
  await scenario('Jeu avec WebGPU (PC 1280×800)', {}, async (page) => {
    await openGame(page, url);
    // Cadence mesurée en 960×540 : sans GPU, une image plus grande dépasse la limite de 100 ms.
    const details = [await measureSimulation(page)];
    await page.setViewportSize(DESKTOP);
    await waitSteps(page, 10);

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
    if (!IS_DEMO) return details;
    trajectory = await readTrajectory(page);
    const height = trajectory.filter((_, i) => i % 3 === 1);
    assert(height[0] === 5 && height.at(-1) < 2, `La caisse n'est pas tombée : ${height[0]} → ${height.at(-1)} m`);
    assert(height.at(-1) > 0.5, `La caisse n'a pas été retenue par la pile : ${height.at(-1)} m`);
    details.push(`caisse lâchée à 5 m, posée sur la pile à ${height.at(-1).toFixed(2)} m`);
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
      const cadence = await measureSimulation(page);
      if (!IS_DEMO) return [cadence];
      const slow = await readTrajectory(page);
      const gap = slow.findIndex((value, i) => value !== trajectory[i]);
      assert(gap === -1, `Trajectoire différente au pas ${Math.floor(gap / 3)} : ${slow[gap]} au lieu de ${trajectory[gap]}`);
      return [cadence, `${slow.length / 3} pas de physique identiques au bit près à ceux du plein framerate`];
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

  const controls = () => scenario(
    'Commandes, caméras et ressenti (PC 1280×800)',
    { viewport: DESKTOP },
    async (page, context) => {
      await openGame(page, url, '&quality=low');
      const cdp = await context.newCDPSession(page);
      // Événements bruts : `code` est la position de la touche, `key` ce qui y est imprimé.
      const key = (type, [code, text]) => cdp.send('Input.dispatchKeyEvent', { type, code, key: text });
      const LAYOUTS = {
        'ZQSD (AZERTY)': [['KeyW', 'z'], ['KeyA', 'q'], ['KeyS', 's'], ['KeyD', 'd']],
        'WASD (QWERTY)': [['KeyW', 'w'], ['KeyA', 'a'], ['KeyS', 's'], ['KeyD', 'd']],
        flèches: ['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight'].map((name) => [name, name]),
      };
      const results = {};
      for (const [name, keys] of Object.entries(LAYOUTS)) {
        results[name] = [];
        for (const pair of keys) {
          await press(page, 'reset');
          await waitSteps(page, 6);
          const from = await playerPosition(page);
          await key('keyDown', pair);
          await waitSteps(page, 14);
          await key('keyUp', pair);
          const to = await playerPosition(page);
          results[name].push([Math.sign(Math.round(to.x - from.x)), Math.sign(Math.round(to.z - from.z))]);
        }
      }
      const expected = JSON.stringify([[0, -1], [-1, 0], [0, 1], [1, 0]]);
      for (const [name, moves] of Object.entries(results)) {
        assert(JSON.stringify(moves) === expected, `${name} : déplacements ${JSON.stringify(moves)} au lieu de ${expected}`);
      }

      await press(page, 'reset');
      await waitSteps(page, 30);
      const shots = [];
      for (const [digit, printed, mode] of [['Digit1', '&', 'tps'], ['Digit2', 'é', 'topdown'], ['Digit3', '"', 'chase']]) {
        await key('keyDown', [digit, printed]);
        await key('keyUp', [digit, printed]);
        await waitSteps(page, 80);
        const active = await page.evaluate(() => window.__SANDBOX__.rig.mode);
        assert(active === mode, `Touche ${digit} : caméra « ${active} » au lieu de « ${mode} »`);
        shots.push(await page.screenshot({ path: capture(`-camera-${mode}`) }));
      }
      await assertAllDifferent(page, shots, 0.1, 'caméras');

      // Choc : la simulation se fige pendant que l'image continue de trembler.
      const shock = await page.evaluate(async () => {
        const { player, crates } = window.__SANDBOX__;
        player.body.teleport({ x: 0, y: 0.02, z: 2 });
        await new Promise((done) => setTimeout(done, 400));
        const speed = () => Math.max(...crates.map(({ velocity: { x, y, z } }) => Math.hypot(x, y, z)));
        const before = { frozen: window.__ENGINE__.stats.frozenSteps, speed: speed() };
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyF', key: 'f' }));
        window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyF', key: 'f' }));
        let fastest = 0;
        for (let i = 0; i < 12; i += 1) {
          await new Promise(requestAnimationFrame);
          fastest = Math.max(fastest, speed());
        }
        return { before, fastest, frozen: window.__ENGINE__.stats.frozenSteps - before.frozen };
      });
      assert(shock.frozen === 3, `Hitstop de ${shock.frozen} pas au lieu de 3 (50 ms)`);
      assert(shock.before.speed < 0.5 && shock.fastest > 2, `Choc sans effet : ${JSON.stringify(shock)}`);

      // Le son ne démarre qu'après un vrai geste ; les événements CDP ci-dessus en sont.
      const button = page.getByRole('button', { name: 'Couper ou remettre le son' });
      await button.click();
      await waitSteps(page, 10);
      const audio = await page.evaluate(() => {
        const { unlocked, muted, volume } = window.__SANDBOX__.audio;
        return { unlocked, muted, volume };
      });
      assert(audio.unlocked && audio.muted && audio.volume === 0.6, `Audio inattendu : ${JSON.stringify(audio)}`);

      // Manette simulée, au format « standard » de la Gamepad API.
      await press(page, 'reset');
      await press(page, 'tps');
      await waitSteps(page, 20);
      const start = await playerPosition(page);
      await page.evaluate(() => {
        const buttons = Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 }));
        const pad = { connected: true, mapping: 'standard', axes: [1, 0, 0, 0], buttons };
        Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [pad, null, null, null] });
      });
      await waitSteps(page, 30);
      const moved = (await playerPosition(page)).x - start.x;
      assert(moved > 0.8, `Stick de manette sans effet (${moved.toFixed(2)} m)`);

      return [
        'ZQSD, WASD et flèches donnent les mêmes déplacements',
        'caméras 1, 2 et 3 distinctes, y compris sans Maj sur AZERTY',
        `choc : hitstop de ${shock.frozen} pas, caisses projetées à ${shock.fastest.toFixed(1)} m/s`,
        'son débloqué au premier geste, coupure active',
        `manette simulée : déplacement de ${moved.toFixed(1)} m`,
      ];
    },
  );

  const phone = () => scenario('Tactile (mobile 390×844)', PHONE, async (page, context) => {
    await openGame(page, url, '&quality=low');
    const cdp = await context.newCDPSession(page);
    const touch = (type, ...points) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
    const layout = () =>
      page.evaluate(() => {
        const { width, height } = document.querySelector('#app').getBoundingClientRect();
        const { documentElement: root } = document;
        return {
          size: [width, height],
          scroll: [scrollX, scrollY, root.scrollWidth - innerWidth, root.scrollHeight - innerHeight],
          zoom: visualViewport.scale,
        };
      });
    const clean = JSON.stringify({ size: [390, 844], scroll: [0, 0, 0, 0], zoom: 1 });
    const assertClean = async (moment) => {
      const state = JSON.stringify(await layout());
      assert(state === clean, `Défilement ou zoom parasite ${moment} : ${state}`);
    };
    await assertClean('au démarrage');

    // Joystick poussé vers le haut, puis saut du second doigt sans lâcher.
    const from = await playerPosition(page);
    await touch('touchStart', [90, 700]);
    for (const y of [680, 660, 640]) await touch('touchMove', [90, y]);
    await waitSteps(page, 25);
    await page.screenshot({ path: capture('-mobile') });
    const jump = await page.locator('[data-engine-action=jump]').boundingBox();
    assert(jump && jump.x + jump.width <= 390 && jump.y + jump.height <= 844, 'Bouton « Saut » hors écran');
    const second = [jump.x + jump.width / 2, jump.y + jump.height / 2];
    await touch('touchStart', [90, 640], second);
    let highest = 0;
    for (let i = 0; i < 12; i += 1) {
      await waitSteps(page, 2);
      highest = Math.max(highest, (await playerPosition(page)).y);
    }
    await touch('touchEnd');
    const to = await playerPosition(page);
    assert(to.z < from.z - 1, `Joystick sans effet : z ${from.z.toFixed(2)} → ${to.z.toFixed(2)}`);
    assert(highest > 0.4, `Bouton « Saut » sans effet (hauteur ${highest.toFixed(2)} m)`);
    await assertClean('après le joystick');

    // Gestes qui font défiler, zoomer ou recharger une page ordinaire.
    await touch('touchStart', [300, 300]);
    for (let y = 300; y <= 700; y += 80) await touch('touchMove', [300, y]);
    await touch('touchEnd');
    await assertClean('après un glissement vertical');
    await touch('touchStart', [150, 400], [240, 400]);
    for (let d = 0; d <= 100; d += 20) await touch('touchMove', [150 - d, 400], [240 + d, 400]);
    await touch('touchEnd');
    await assertClean('après un pincement');
    for (let i = 0; i < 2; i += 1) {
      await touch('touchStart', [300, 300]);
      await touch('touchEnd');
    }
    await waitSteps(page, 20);
    await assertClean('après un double appui');

    await page.getByRole('button', { name: 'Caméra de dessus' }).tap();
    await waitSteps(page, 90);
    assert((await page.evaluate(() => window.__SANDBOX__.rig.mode)) === 'topdown', 'Bouton de caméra sans effet');
    assert(await page.evaluate(() => window.__SANDBOX__.audio.unlocked), 'Son non débloqué au doigt');
    await page.screenshot({ path: capture('-mobile-dessus') });
    return [
      `joystick et saut simultanés : ${(from.z - to.z).toFixed(1)} m parcourus, saut à ${highest.toFixed(1)} m`,
      'aucun défilement ni zoom après glissement, pincement et double appui',
      'boutons de caméra utilisables et son débloqué au doigt',
    ];
  });

  const hotReload = () => scenario('config.json modifié en direct', {}, async (page) => {
    await openGame(page, studioServer.gameUrl, '&quality=low');
    await page.evaluate(() => {
      window.__samepage = true;
    });
    const file = join(GAME_COPY, 'config.json');
    const original = readFileSync(file, 'utf8');
    const save = (change) => {
      const next = JSON.parse(original);
      change(next);
      writeFileSync(file, JSON.stringify(next, null, 2));
    };
    const problem = page.locator('[data-engine-config-error]');
    const before = await page.screenshot();

    const started = Date.now();
    save((next) => {
      next.physics.gravity = -3;
      next.lighting.background = '#c2410c';
      next.camera.tps.distance = 14;
    });
    await page.waitForFunction(() => window.__SANDBOX__.physics.gravity === -3, null, { timeout: 10_000 });
    const delay = Date.now() - started;
    await waitSteps(page, 90);
    await assertAllDifferent(page, [before, await page.screenshot({ path: capture('-config') })], 0.2, 'configurations');

    save((next) => {
      next.physics.gravity = 'forte';
    });
    await problem.filter({ hasText: 'physics.gravity : nombre attendu' }).waitFor({ timeout: 5000 });
    writeFileSync(file, '{ "physics": ');
    await problem.filter({ hasText: 'JSON illisible' }).waitFor({ timeout: 5000 });
    const kept = await page.evaluate(() => window.__SANDBOX__.physics.gravity);
    assert(kept === -3, `Une erreur de saisie a changé la gravité : ${kept}`);

    writeFileSync(file, original);
    await page.waitForFunction(() => window.__SANDBOX__.physics.gravity === -24, null, { timeout: 10_000 });
    assert((await problem.count()) === 0, "Le message d'erreur reste affiché après correction");
    assert(await page.evaluate(() => window.__samepage === true), 'La page a été rechargée');
    return [
      `gravité, fond et caméra appliqués en ${delay} ms, sans rechargement`,
      'erreurs de saisie signalées, dernières valeurs valides conservées',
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
  if (IS_DEMO) await together([controls, phone, hotReload]);
  await together([pwa, studio]);

  console.log(`\n✓ Vérification réussie\n  Captures :\n    ${captures.join('\n    ')}`);
} catch (error) {
  console.error(`\n✗ Échec : ${error.message}`);
  process.exitCode = 1;
} finally {
  await closeServer();
  await studioServer?.close();
  rmSync(GAME_COPY, { recursive: true, force: true });
}
