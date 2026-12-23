/**
 * Vérifie le build dans un vrai navigateur headless et produit des captures PNG.
 * À lancer via `npm run verify`, qui construit d'abord dist/.
 *
 * WebGPU est émulé par le processeur (SwiftShader) pour un résultat identique sur toutes
 * les machines : le FPS affiché ici ne dit rien des performances sur un vrai GPU.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { AUTOPLAY_SCREENS, readAutoplay } from './autoplay.mjs';
import { openInStudio, photograph, renderContactSheet, startStudioServer, waitForAsset, waitForStudio } from './contact-sheet.mjs';
import { assert, WEBGPU_ARGS } from './lib.mjs';
import { lightmapOf, runPython, SAMPLE, shootReferenceView } from './visual-diff.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const GAME = process.env.GAME ?? 'sandbox-demo';
/** Les essais de physique, commandes et réglages s'appuient sur le contenu de la démo. */
const IS_DEMO = GAME === 'sandbox-demo';
const OUT = join(ROOT, 'artifacts', 'verify');
const DEMO_ASSET = join(ROOT, 'games', 'sandbox-demo', 'public', 'assets', 'crate.glb');
/** Durée d'image au-delà de laquelle le moteur ralentit au lieu de sauter (FixedLoop). */
const MAX_FRAME_MS = 100;
const DESKTOP = { width: 1280, height: 800 };
const PHONE = AUTOPLAY_SCREENS.mobile;
/** Sans GPU, seule une petite image tient les 100 ms par image au-delà desquels le moteur ralentit le temps. */
/**
 * Ces délais repèrent un blocage, ils ne mesurent aucune performance : la CI, plus lente et sans GPU, en a de
 * plus longs. Les cadences, elles, sont contrôlées par `measureSimulation`.
 */
const patient = (ms) => ms * (process.env.CI ? 3 : 1);
const TINY = { width: 120, height: 68 };
/** Allers-retours entre l'éditeur et le jeu : une fuite se voit dès le deuxième. */
const TEST_CYCLES = 3;
const SMALL = { width: 480, height: 270 };

/** Ouvre une page dans un profil neuf et échoue à la moindre erreur console, page ou réseau. */
async function scenario(name, { initScript, ...options }, run) {
  const log = [`\n▶ ${name}`];
  const profile = mkdtempSync(join(tmpdir(), 'verify-'));
  const context = await chromium.launchPersistentContext(profile, {
    args: WEBGPU_ARGS,
    viewport: SMALL,
    ...options,
  });
  try {
    context.setDefaultTimeout(patient(30_000));
    const page = await context.newPage();
    const errors = [];
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(`console : ${message.text()}`);
      if (message.type() === 'warning') log.push(`  ! avertissement : ${message.text()}`);
    });
    page.on('pageerror', (error) => errors.push(`page : ${error.message}`));
    page.on('requestfailed', (request) => {
      // Sous Windows, Chromium annule la lecture en cours d'un blob vidéo quand inspectClip y saute : ce n'est pas une panne.
      const seekAbort =
        request.resourceType() === 'media' &&
        request.url().startsWith('blob:') &&
        request.failure()?.errorText === 'net::ERR_ABORTED';
      if (!seekAbort) errors.push(`réseau : ${request.url()} (${request.failure()?.errorText ?? 'échec'})`);
    });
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
    // Sous Windows, Chromium garde des fichiers du profil verrouillés un moment après sa fermeture.
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (error) {
      console.warn(`  ! profil temporaire laissé en place (${error.code}) : ${profile}`);
    }
  }
}

async function openGame(page, url, query = '') {
  await page.goto(`${url}?debug${query}`);
  await page
    .waitForFunction(() => (window.__ENGINE__?.stats.steps ?? 0) > 30, null, { timeout: patient(45_000) })
    .catch(async () => {
      const text = await page.locator('#app').innerText();
      throw new Error(`Le jeu n'a pas démarré. Contenu affiché : ${text}`);
    });
}

/**
 * Mesure la cadence sur l'horloge du navigateur et contrôle qu'aucun temps ne disparaît.
 *
 * Le moteur abandonne volontairement ce qui dépasse MAX_FRAME_MS dans une image. Sans GPU, le rendu tourne juste
 * à cette limite : on compare donc le temps abandonné à la durée réelle de chaque image, pas à un seuil.
 */
async function measureSimulation(page, durationMs = 3000) {
  const sample = await page.evaluate(
    ([duration, maxFrameMs]) =>
      new Promise((done) => {
        const excess = [];
        let start;
        let last;
        const tick = (now) => {
          const { steps, droppedMs } = window.__ENGINE__.stats;
          if (last !== undefined) excess.push(Math.max(0, now - last - maxFrameMs));
          last = now;
          // La première image ne sert qu'à connaître la durée de la suivante.
          if (excess.length === 1) start = { now, steps, droppedMs };
          if (!start || now - start.now < duration) return requestAnimationFrame(tick);
          done({ elapsed: now - start.now, steps: steps - start.steps, dropped: droppedMs - start.droppedMs, excess });
        };
        requestAnimationFrame(tick);
      }),
    [durationMs, MAX_FRAME_MS],
  );
  const { elapsed, steps, dropped, excess } = sample;
  const hz = (steps * 1000) / (elapsed - dropped);
  const fps = ((excess.length - 1) * 1000) / elapsed;
  assert(Math.abs(hz - 60) <= 2, `Simulation à ${hz.toFixed(1)} Hz au lieu de 60`);
  // Le jeu lit l'image avant ou après cette mesure : la période peut être décalée d'une image.
  const sum = (values) => values.reduce((total, value) => total + value, 0);
  const expected = [excess.slice(1), excess.slice(0, -1)].map(sum);
  assert(
    expected.some((value) => Math.abs(value - dropped) < 1),
    `${dropped.toFixed(0)} ms abandonnées par le moteur, ${expected.map((value) => value.toFixed(0)).join(' ou ')} attendues`,
  );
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
      let [changed, total, light] = [0, 0, 0];
      for (let i = 0; i < a.length; i += 4) {
        colors.add((a[i] << 16) | (a[i + 1] << 8) | a[i + 2]);
        const delta = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
        if (delta > 30) changed += 1;
        total += delta / 3;
        light += (b[i] + b[i + 1] + b[i + 2] - a[i] - a[i + 1] - a[i + 2]) / 3;
      }
      return { colors: colors.size, changedRatio: changed / (a.length / 4), mean: total / (a.length / 4), brighter: light / (a.length / 4) };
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
const readCar = (page) =>
  page.evaluate(() => {
    const { vehicle } = window.__SANDBOX__;
    const { x, y, z } = vehicle.body.position;
    return { x, y, z, speed: vehicle.speed, heading: vehicle.heading, braking: vehicle.isBraking };
  });

/** Contrôle que les éléments d'interface visibles tiennent à l'écran sans se recouvrir. */
async function assertTidyHud(page) {
  await assertNoOverlap(page, false);
  const count = await assertNoOverlap(page, true);
  await page.evaluate(() => document.querySelector('#app').style.removeProperty('letter-spacing'));
  return count;
}

/** `strained` : police large et chrono de tour affiché, le pire cas chez un joueur. */
async function assertNoOverlap(page, strained) {
  const boxes = await page.evaluate((isStrained) => {
    const status = document.querySelector('.status');
    if (isStrained) {
      document.querySelector('#app').style.letterSpacing = '0.07em';
      if (status) status.textContent = '188 km/h · vue poursuite · tour 128,8 s';
    }
    const selector =
      '#app output, .status, .help, .hud button, [data-engine-debug], [data-engine-autoplay], [data-engine-clip], [data-engine-stick], [data-engine-action]';
    return [...document.querySelectorAll(selector)]
      .filter((element) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
      .map((element) => {
        const { left, top, right, bottom } = element.getBoundingClientRect();
        return { name: (element.textContent.trim() || element.className || 'joystick').slice(0, 24), left, top, right, bottom };
      });
  }, strained);
  const { width, height } = page.viewportSize();
  for (const [i, a] of boxes.entries()) {
    assert(a.left >= 0 && a.top >= 0 && a.right <= width && a.bottom <= height, `« ${a.name} » dépasse de l'écran`);
    for (const b of boxes.slice(i + 1)) {
      const overlaps = a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      assert(!overlaps, `« ${a.name} » recouvre « ${b.name} »`);
    }
  }
  return boxes.length;
}

/** Relit un clip comme le ferait un lecteur vidéo : durée, dimensions, image non noire, piste son. */
function inspectClip(page, path) {
  return page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const video = document.createElement('video');
    video.muted = true;
    video.src = URL.createObjectURL(new Blob([bytes]));
    const event = (name) =>
      new Promise((done, fail) => {
        video.addEventListener(name, done, { once: true });
        video.addEventListener('error', () => fail(new Error(`Clip illisible : ${video.error?.message}`)), { once: true });
      });
    await event('loadeddata');
    const { duration, videoWidth: width, videoHeight: height } = video;
    // « seeked » précède parfois l'affichage de la trame : la lire trop tôt donnerait du noir.
    const target = duration * 0.8;
    const shown = new Promise((done, fail) => {
      const check = (_, { mediaTime }) => (mediaTime > target - 2 ? done() : video.requestVideoFrameCallback(check));
      video.requestVideoFrameCallback(check);
      setTimeout(() => fail(new Error('Clip : aucune trame affichée après 10 s')), 10_000);
    });
    video.currentTime = target;
    await Promise.all([event('seeked'), shown]);
    const context2d = new OffscreenCanvas(width, height).getContext('2d');
    context2d.drawImage(video, 0, 0);
    const { data } = context2d.getImageData(0, 0, width, height);
    let light = 0;
    for (let i = 0; i < data.length; i += 4) light += (data[i] + data[i + 1] + data[i + 2]) / 3;
    const sounds = video.captureStream().getAudioTracks().length;
    return { duration, width, height, light: light / (data.length / 4), sounds };
  }, readFileSync(path).toString('base64'));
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
/** L'éditeur a sa propre copie : son scénario réécrit level.json pendant que d'autres le lisent. */
const EDITED_COPY = mkdtempSync(join(ROOT, 'artifacts', 'game-copy-'));
/** Un jeu branché sur la petite bibliothèque d'exemple, importée d'avance : Blender n'est pas nécessaire. */
const LIBRARY_COPY = mkdtempSync(join(ROOT, 'artifacts', 'game-copy-'));
const captures = [];
const capture = (suffix) => {
  const path = join(OUT, `${GAME}${suffix}.png`);
  captures.push(relative(ROOT, path));
  return path;
};

const server = await preview({ root: ROOT, configFile: join(ROOT, 'vite.config.ts'), logLevel: 'warn' });
let studioServer;
let editorServer;
let libraryServer;
let serverClosed = false;
const closeServer = async () => {
  if (serverClosed) return;
  serverClosed = true;
  await server.close();
};

try {
  const url = server.resolvedUrls.local[0];
  // Copie jetable : tester le rechargement à chaud ne doit jamais modifier les vrais réglages.
  cpSync(join(ROOT, 'games', GAME), GAME_COPY, { recursive: true });
  cpSync(join(ROOT, 'games', GAME), EDITED_COPY, { recursive: true });
  studioServer = await startStudioServer(GAME_COPY);
  editorServer = await startStudioServer(EDITED_COPY);
  cpSync(join(ROOT, 'games', GAME), LIBRARY_COPY, { recursive: true });
  process.env.ASSET_LIBRARY = join(ROOT, 'tools', 'samples', 'assets');
  libraryServer = await startStudioServer(LIBRARY_COPY);
  delete process.env.ASSET_LIBRARY;

  await scenario('Jeu avec WebGPU', { viewport: TINY }, async (page) => {
    await openGame(page, url);
    const details = [await measureSimulation(page)];
    await page.setViewportSize(DESKTOP);
    await waitSteps(page, 10);

    const first = await page.screenshot({ path: capture('') });
    if (IS_DEMO) await page.keyboard.down('ArrowUp');
    await waitSteps(page, 30);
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

  /** Résumés du pilote automatique : tous doivent finir exactement au même endroit. */
  const autoplays = {};
  const autoplay = (name, options) => () =>
    scenario(`Pilote automatique /?auto=1 (${name})`, options, async (page) => {
      await page.goto(`${url}?auto=1`);
      // Le joueur appuie partout : le pilote doit l'ignorer.
      await page.keyboard.down('ArrowLeft');
      const summary = await readAutoplay(page, patient(90_000));
      autoplays[name] = summary;
      const shot = await page.screenshot({ path: capture(`-auto-${name}`) });
      assert(summary.consoleErrors === 0, `${summary.consoleErrors} erreur(s) comptée(s) par le jeu`);
      assert(summary.steps - summary.frozenSteps === 300, `${summary.steps - summary.frozenSteps} pas au lieu de 300`);
      const { colors } = await comparePixels(page, shot, shot);
      assert(colors > 200, `Image presque unie (${colors} couleurs)`);
      const counters = await page.locator('[data-engine-debug]').innerText();
      assert(/^[\d\s]+ instances · [\d\s]+ draw calls$/.test(counters), `Compteurs inattendus : « ${counters} »`);
      assert(summary.instances > 500 && summary.drawCalls > 0, `Végétation absente : ${JSON.stringify(summary)}`);
      const tidy = name === 'petite-image' ? 0 : await assertTidyHud(page);
      return [
        `300 pas joués, FPS médian ${summary.medianFps} sans GPU, palier « ${summary.tier} »`,
        `voiture arrivée en x ${summary.state.x.toFixed(2)}, z ${summary.state.z.toFixed(2)} à ${(summary.state.speed * 3.6).toFixed(0)} km/h`,
        `compteurs affichés : « ${counters.replace(/\s/g, ' ')} »`,
        ...(tidy ? [`${tidy} éléments d'interface sans recouvrement`] : []),
      ];
    });

  const throttled = () =>
    scenario(
      'Rendu bridé',
      {
        viewport: TINY,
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
      return [`scène rendue avec ombres et post-traitement (${colors} couleurs)`, 'densité plafonnée à 2'];
    },
  );

  /** Compte plantes et appels de dessin en plusieurs points du circuit, avec puis sans végétation. */
  const vegetation = (tier, minimum, cap) => () =>
    scenario(`Végétation, palier « ${tier} »`, { viewport: { width: 320, height: 180 } }, async (page) => {
      await openGame(page, url, `&quality=${tier}`);
      const samples = [];
      for (const point of [[46, -30, 0], [46, 20, 0], [34, 70, -1.1], [-32, 48, 3.14]]) {
        samples.push(
          await page.evaluate(async ([x, z, heading]) => {
            const { vehicle, rig, terrain, vegetation: plants } = window.__SANDBOX__;
            const turn = { x: 0, y: Math.sin(heading / 2), z: 0, w: Math.cos(heading / 2) };
            vehicle.body.teleport({ x, y: terrain.height(x, z) + 0.1, z }, turn);
            rig.snap();
            const measure = async (visible) => {
              plants.object.visible = visible;
              for (let i = 0; i < 3; i += 1) await new Promise(requestAnimationFrame);
              return { ...window.__ENGINE__.stats };
            };
            const [bare, full] = [await measure(false), await measure(true)];
            return { instances: full.instances, added: full.drawCalls - bare.drawCalls };
          }, point),
        );
      }
      await page.screenshot({ path: capture(`-vegetation-${tier}`) });
      const counts = samples.map(({ instances }) => instances);
      const added = samples.map((sample) => sample.added);
      assert(Math.min(...counts) >= minimum, `${Math.min(...counts)} plantes affichées, ${minimum} attendues`);
      assert(Math.max(...counts) <= cap, `${Math.max(...counts)} plantes affichées, plafond de ${cap}`);
      assert(Math.min(...added) > 0 && Math.max(...added) < 15, `Appels de dessin ajoutés : ${added.join(', ')}`);
      return [
        `${counts.join(', ')} plantes en ${samples.length} points du circuit`,
        `${Math.max(...added)} appels de dessin ajoutés au plus, ombres comprises (limite : 15)`,
      ];
    });

  /** Coupe chaque effet seul, sur une scène figée : l'image doit changer bien plus que d'une image à l'autre. */
  const effects = () => scenario('Effets d\'image (palier high)', { viewport: { width: 400, height: 225 } }, async (page) => {
    await openGame(page, url, '&quality=high');
    await page.addStyleTag({ content: 'body *:not(canvas):not(:has(canvas)) { visibility: hidden !important }' });
    const usual = JSON.parse(readFileSync(join(ROOT, 'games/sandbox-demo/config.json'), 'utf8')).image;
    const shoot = async (settings) => {
      await page.evaluate(async (next) => {
        const { image, vegetation: plants } = window.__SANDBOX__;
        plants.object.visible = false; // L'herbe, plus fine qu'un pixel ici, scintille et noierait la mesure.
        image.tune(next);
        for (let i = 0; i < 8; i += 1) await new Promise(requestAnimationFrame);
      }, { ...usual, grain: 0, ...settings });
      return page.screenshot({ clip: { x: 140, y: 85, width: 120, height: 90 } }); // La voiture et son ombre.
    };
    await shoot({}); // La voiture finit de se poser.
    const reference = await shoot({});
    const noise = await comparePixels(page, reference, await shoot({}));
    const found = [];
    const check = (name, change, limit) => {
      assert(change > limit, `${name} ne change pas l'image : écart ${change.toFixed(3)}, minimum ${limit.toFixed(3)}`);
      found.push(`${name} ${change.toFixed(2)}`);
    };
    // Couper une ombre ne peut qu'éclaircir, alors que le bruit s'annule en moyenne.
    for (const name of ['ambientOcclusion', 'contactShadows']) {
      const { brighter } = await comparePixels(page, reference, await shoot({ [name]: 0 }));
      check(name, brighter, Math.max(0.05, Math.abs(noise.brighter) * 2));
    }
    for (const [name, value] of Object.entries({ reflections: 8, bloomStrength: 1, saturation: 0, contrast: 1.5, sharpness: 1 })) {
      const { mean } = await comparePixels(page, reference, await shoot({ [name]: value }));
      check(name, mean, noise.mean * 1.25);
    }
    return [`écart moyen par effet : ${found.join(', ')} (bruit : ${noise.mean.toFixed(2)}, signé ${noise.brighter.toFixed(3)})`];
  });

  const relief = () => scenario('Voiture lancée hors piste sur le relief', { viewport: TINY }, async (page) => {
    await openGame(page, url);
    await page.evaluate(() => {
      const { vehicle, terrain, rig } = window.__SANDBOX__;
      const [x, z] = [-8, 0]; // Au milieu du circuit : collines, aucune piste.
      vehicle.body.teleport({ x, y: terrain.height(x, z) + 0.3, z }, { x: 0, y: 0, z: 0, w: 1 });
      rig.snap();
      const { body } = vehicle;
      const seen = (window.__relief = { lowest: Infinity, heights: [], travelled: 0, last: { x, z } });
      const watch = () => {
        const { x: px, y, z: pz } = body.position;
        const ground = terrain.height(px, pz);
        seen.lowest = Math.min(seen.lowest, y - ground);
        seen.heights.push(ground);
        seen.travelled += Math.hypot(px - seen.last.x, pz - seen.last.z);
        seen.last = { x: px, z: pz };
        requestAnimationFrame(watch);
      };
      watch();
    });
    await page.keyboard.down('ArrowUp');
    await waitSteps(page, 420);
    const { lowest, heights, travelled } = await page.evaluate(() => window.__relief);
    const climb = Math.max(...heights) - Math.min(...heights);
    assert(travelled > 40, `Voiture bloquée après ${travelled.toFixed(0)} m`);
    assert(climb > 1.5, `Trajet presque plat (${climb.toFixed(1)} m) : le relief n'est pas testé`);
    assert(lowest > -0.5, `La voiture est passée ${(-lowest).toFixed(2)} m sous le sol`);
    return [`${travelled.toFixed(0)} m parcourus, ${climb.toFixed(1)} m de dénivelé, jamais sous le sol`];
  });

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
      const title = await page.getByRole('alert').getByRole('heading').innerText({ timeout: patient(5000) });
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
      await notice.waitFor({ timeout: patient(10_000) });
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
    await page.locator('#info[data-state=error]').waitFor({ timeout: patient(5000) });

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

  const readable = () => scenario('Lisibilité de la voiture (palier medium)', {}, async (page) => {
    await openGame(page, url, '&quality=medium');
    // Les balises et caisses dorment, la voiture est arrêtée : seule sa présence change l'image.
    await page.evaluate(() => {
      for (const name of ['.hud', '.status', '.help', 'output', '[data-engine-debug]']) {
        document.querySelector(name).style.display = 'none';
      }
      window.__SANDBOX__.vegetation.tune({ wind: 0 }); // L'herbe qui bouge fausserait la comparaison.
    });
    await waitSteps(page, 30);
    const shown = await page.screenshot({ path: capture('-medium') });
    await page.evaluate(() => {
      window.__SANDBOX__.vehicle.body.object.visible = false;
    });
    await waitSteps(page, 12);
    const hidden = await page.screenshot();
    const { contrast, area, black } = await page.evaluate(
      async (images) => {
        const [a, b] = await Promise.all(
          images.map(async (base64) => {
            const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
            const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
            const context2d = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
            context2d.drawImage(bitmap, 0, 0);
            return context2d.getImageData(0, 0, bitmap.width, bitmap.height).data;
          }),
        );
        let [sum, count, dark] = [0, 0, 0];
        for (let i = 0; i < a.length; i += 4) {
          const delta = Math.hypot(a[i] - b[i], a[i + 1] - b[i + 1], a[i + 2] - b[i + 2]);
          if (delta > 24) {
            sum += delta;
            count += 1;
          }
          if (Math.max(a[i], a[i + 1], a[i + 2]) < 12) dark += 1;
        }
        const pixels = a.length / 4;
        return { contrast: sum / count, area: count / pixels, black: dark / pixels };
      },
      [shown.toString('base64'), hidden.toString('base64')],
    );
    const percent = (ratio) => `${(ratio * 100).toFixed(1)} %`;
    assert(area > 0.03, `Voiture presque invisible : ${percent(area)} de l'image`);
    assert(contrast > 60, `Voiture trop proche du décor : écart moyen de ${contrast.toFixed(0)} sur 441`);
    assert(black < 0.02, `Ombres bouchées : ${percent(black)} de pixels noirs`);
    return [
      `silhouette : ${percent(area)} de l'image, écart moyen de ${contrast.toFixed(0)} avec le décor`,
      `${percent(black)} de pixels noirs`,
    ];
  });

  const clip = () => scenario('Clip vidéo sur la touche C', {}, async (page) => {
    await openGame(page, url, '&quality=low');
    await page.keyboard.down('ArrowUp');
    const indicator = page.locator('[data-engine-clip]');
    const save = async (trigger, suffix) => {
      const waiting = page.waitForEvent('download', { timeout: patient(30_000) });
      await trigger();
      const download = await waiting;
      assert(/^sandbox-demo-.+\.webm$/.test(download.suggestedFilename()), `Nom inattendu : ${download.suggestedFilename()}`);
      const path = join(OUT, `${GAME}${suffix}.webm`);
      await download.saveAs(path);
      captures.push(relative(ROOT, path));
      return { ...(await inspectClip(page, path)), size: statSync(path).size };
    };

    await page.keyboard.press('c');
    await indicator.filter({ hasText: /REC \d/ }).waitFor({ timeout: patient(5000) });
    const before = await page.evaluate(() => window.__ENGINE__.stats.steps);
    const full = await save(async () => {
      await page.waitForTimeout(2000);
      await assertTidyHud(page);
      await page.screenshot({ path: capture('-rec') });
    }, '-clip');
    const steps = (await page.evaluate(() => window.__ENGINE__.stats.steps)) - before;
    assert(full.duration > 9.5 && full.duration < 11, `Clip de ${full.duration} s au lieu de 10`);
    assert(full.width === SMALL.width && full.height === SMALL.height, `Clip en ${full.width}×${full.height}`);
    assert(full.light > 20, 'Clip noir');
    assert(full.sounds === 1, 'Clip sans piste son');
    assert(steps > 100, `La simulation s'est arrêtée pendant l'enregistrement (${steps} pas)`);

    await page.keyboard.press('c');
    await indicator.filter({ hasText: /REC 2/ }).waitFor({ timeout: patient(8000) });
    const short = await save(() => page.keyboard.press('c'), '-clip-court');
    assert(short.duration > 1.8 && short.duration < 4, `Arrêt manuel : clip de ${short.duration} s`);
    await indicator.filter({ hasText: /enregistré/ }).waitFor({ timeout: patient(5000) });
    return [
      `arrêt automatique : ${full.duration.toFixed(2)} s, ${full.width}×${full.height}, image et son, ${(full.size / 1e6).toFixed(1)} Mo`,
      `arrêt manuel : ${short.duration.toFixed(2)} s`,
      `jeu actif pendant l'enregistrement (${steps} pas)`,
    ];
  });

  const controls = () => scenario('Commandes, caméras et ressenti', {}, async (page, context) => {
    await openGame(page, url, '&quality=low');
    const cdp = await context.newCDPSession(page);
    // Événements bruts : `code` est la position de la touche, `key` ce qui y est imprimé.
    const key = (type, [code, text]) => cdp.send('Input.dispatchKeyEvent', { type, code, key: text });
    const LAYOUTS = {
      'ZQSD (AZERTY)': [['KeyW', 'z'], ['KeyA', 'q'], ['KeyS', 's'], ['KeyD', 'd']],
      'WASD (QWERTY)': [['KeyW', 'w'], ['KeyA', 'a'], ['KeyS', 's'], ['KeyD', 'd']],
      flèches: ['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight'].map((name) => [name, name]),
    };
    const start = await readCar(page);
    for (const [name, [up, left, down, right]] of Object.entries(LAYOUTS)) {
      const results = [];
      for (const keys of [[up], [down], [up, left], [up, right]]) {
        await press(page, 'reset');
        await waitSteps(page, 2);
        for (const pair of keys) await key('keyDown', pair);
        await waitSteps(page, 40);
        for (const pair of keys) await key('keyUp', pair);
        const car = await readCar(page);
        results.push([Math.sign(Math.round(car.z - start.z)), Math.sign(Math.round(car.heading * 20))]);
      }
      // Avancer, reculer, tourner à gauche (cap positif), tourner à droite.
      const expected = JSON.stringify([[1, 0], [-1, 0], [1, 1], [1, -1]]);
      assert(JSON.stringify(results) === expected, `${name} : ${JSON.stringify(results)} au lieu de ${expected}`);
    }

    await key('keyDown', ['Space', ' ']);
    await waitSteps(page, 6);
    assert((await readCar(page)).braking, 'Frein à main sans effet');
    await key('keyUp', ['Space', ' ']);

    await press(page, 'reset');
    await page.setViewportSize(DESKTOP);
    const shots = [];
    for (const [digit, printed, mode] of [['Digit1', '&', 'tps'], ['Digit2', 'é', 'topdown'], ['Digit3', '"', 'chase']]) {
      await key('keyDown', [digit, printed]);
      await key('keyUp', [digit, printed]);
      await waitSteps(page, 80);
      const active = await page.evaluate(() => window.__SANDBOX__.rig.mode);
      assert(active === mode, `Touche ${digit} : caméra « ${active} » au lieu de « ${mode} »`);
      shots.push(await page.screenshot({ path: capture(`-camera-${mode}`) }));
    }
    // Les vues 1 et 3 partent du même point derrière la voiture : l'écart vient du cadrage.
    await assertAllDifferent(page, shots, 0.05, 'caméras');
    const hudParts = await assertTidyHud(page);
    await page.setViewportSize(SMALL);

    // Choc : la simulation se fige pendant que l'image continue de trembler.
    const shock = await page.evaluate(async () => {
      const { vehicle, level } = window.__SANDBOX__;
      const crates = level.tagged('caisse').map(({ body }) => body);
      const crate = crates[0].position;
      const frozenBefore = window.__ENGINE__.stats.frozenSteps;
      vehicle.body.teleport({ x: crate.x, y: crate.y + 0.05, z: crate.z - 6 });
      vehicle.body.setVelocity({ x: 0, y: 0, z: 18 });
      let fastest = 0;
      for (let i = 0; i < 25; i += 1) {
        await new Promise(requestAnimationFrame);
        for (const { velocity: { x, y, z } } of crates) fastest = Math.max(fastest, Math.hypot(x, y, z));
      }
      return { fastest, frozen: window.__ENGINE__.stats.frozenSteps - frozenBefore };
    });
    assert(shock.frozen >= 3 && shock.frozen % 3 === 0, `Hitstop de ${shock.frozen} pas au lieu de 3 par choc (50 ms)`);
    assert(shock.fastest > 4, `Choc sans effet : ${JSON.stringify(shock)}`);

    // Le son ne démarre qu'après un vrai geste ; les événements CDP ci-dessus en sont.
    await page.getByRole('button', { name: 'Couper ou remettre le son' }).click();
    await waitSteps(page, 10);
    const audio = await page.evaluate(() => {
      const { unlocked, muted, volume } = window.__SANDBOX__.audio;
      return { unlocked, muted, volume };
    });
    assert(audio.unlocked && audio.muted && audio.volume === 0.6, `Audio inattendu : ${JSON.stringify(audio)}`);

    // Manette simulée, au format « standard » de la Gamepad API : gâchette droite et stick à droite.
    await press(page, 'reset');
    await waitSteps(page, 6);
    await page.evaluate(() => {
      const buttons = Array.from({ length: 17 }, (_, i) => ({ pressed: i === 7, touched: i === 7, value: Number(i === 7) }));
      const pad = { connected: true, mapping: 'standard', axes: [1, 0, 0, 0], buttons };
      Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [pad, null, null, null] });
    });
    await waitSteps(page, 50);
    const padded = await readCar(page);
    assert(padded.speed > 3 && padded.heading < -0.1, `Manette sans effet : ${JSON.stringify(padded)}`);

    return [
      'ZQSD, WASD et flèches conduisent pareil, frein à main sur Espace',
      'caméras 1, 2 et 3 distinctes, y compris sans Maj sur AZERTY',
      `${hudParts} éléments d'interface sans recouvrement en 1280×800`,
      `choc : hitstop de 3 pas, caisses projetées à ${shock.fastest.toFixed(1)} m/s`,
      'son débloqué au premier geste, coupure active',
      `manette simulée : ${(padded.speed * 3.6).toFixed(0)} km/h en virage`,
    ];
  });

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

    // Joystick poussé vers le haut, puis frein à main du second doigt sans lâcher.
    const from = await readCar(page);
    await touch('touchStart', [90, 700]);
    for (const y of [680, 660, 640]) await touch('touchMove', [90, y]);
    await waitSteps(page, 40);
    await page.screenshot({ path: capture('-mobile') });
    const moving = await readCar(page);
    const brake = await page.locator('[data-engine-action=handbrake]').boundingBox();
    await touch('touchStart', [90, 640], [brake.x + brake.width / 2, brake.y + brake.height / 2]);
    await waitSteps(page, 8);
    const braked = await readCar(page);
    await touch('touchEnd');
    assert(moving.z > from.z + 1, `Joystick sans effet : z ${from.z.toFixed(2)} → ${moving.z.toFixed(2)}`);
    assert(braked.braking && !moving.braking, 'Bouton « Frein » sans effet');
    await waitSteps(page, 6); // Le joystick revient à sa place.
    const hudParts = await assertTidyHud(page);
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
    await page.getByRole('button', { name: 'Enregistrer un clip' }).tap();
    await page.locator('[data-engine-clip=recording]').waitFor({ timeout: patient(5000) });
    await assertTidyHud(page);
    const download = page.waitForEvent('download', { timeout: patient(10_000) });
    await page.getByRole('button', { name: 'Enregistrer un clip' }).tap();
    await download;
    await page.screenshot({ path: capture('-mobile-dessus') });
    return [
      `joystick et frein à main simultanés : ${(moving.speed * 3.6).toFixed(0)} km/h atteints`,
      `${hudParts} éléments d'interface sans recouvrement en 390×844`,
      'clip lancé au doigt par le bouton discret',
      'aucun défilement ni zoom après glissement, pincement et double appui',
      'boutons de caméra utilisables et son débloqué au doigt',
    ];
  });

  const hotReload = () => scenario('config.json et level.json modifiés en direct', {}, async (page) => {
    await openGame(page, studioServer.gameUrl, '&quality=low');
    await page.evaluate(() => {
      window.__samepage = true;
    });
    const file = join(GAME_COPY, 'config.json');
    const original = readFileSync(file, 'utf8');
    const levelFile = join(GAME_COPY, 'public', 'level.json');
    const originalLevel = readFileSync(levelFile, 'utf8');
    const saver = (path, text) => (change) => {
      const next = JSON.parse(text);
      change(next);
      writeFileSync(path, JSON.stringify(next, null, 2));
    };
    const [save, saveLevel] = [saver(file, original), saver(levelFile, originalLevel)];
    const problem = page.locator('[data-engine-config-error]');
    const before = await page.screenshot();

    const started = Date.now();
    save((next) => {
      next.physics.gravity = -3;
      next.camera.chase.distance = 14;
    });
    saveLevel((next) => {
      next.lighting.sunElevation = 60;
      next.lighting.sunAzimuth = 200;
    });
    await page.waitForFunction(
      () => window.__SANDBOX__.physics.gravity === -3 && window.__SANDBOX__.level.data.lighting.sunElevation === 60,
      null,
      { timeout: patient(10_000) },
    );
    const delay = Date.now() - started;
    await waitSteps(page, 90);
    await assertAllDifferent(page, [before, await page.screenshot({ path: capture('-config') })], 0.2, 'configurations');

    save((next) => {
      next.physics.gravity = 'forte';
    });
    await problem.filter({ hasText: 'physics.gravity : nombre attendu' }).waitFor({ timeout: patient(5000) });
    writeFileSync(file, '{ "physics": ');
    await problem.filter({ hasText: 'JSON illisible' }).waitFor({ timeout: patient(5000) });
    saveLevel((next) => {
      next.objects[2].position[1] = 'haut';
    });
    await problem.filter({ hasText: 'objects[2].position[1] : nombre attendu' }).waitFor({ timeout: patient(5000) });
    const kept = await page.evaluate(() => window.__SANDBOX__.physics.gravity);
    assert(kept === -3, `Une erreur de saisie a changé la gravité : ${kept}`);

    // Densité : la végétation change, le relief et la voiture ne bougent pas.
    const readWorld = () =>
      page.evaluate(() => {
        const { terrain, vehicle } = window.__SANDBOX__;
        const { x, y, z } = vehicle.body.position;
        const { instances } = window.__ENGINE__.stats;
        return { instances, version: terrain.version, relief: terrain.height(-20, 5), x, z, above: y - terrain.height(x, z) };
      });
    const planted = await readWorld();
    saveLevel((next) => {
      next.vegetation.density = 0.2;
    });
    await page.waitForFunction((full) => window.__ENGINE__.stats.instances < full * 0.5, planted.instances, { timeout: patient(10_000) });
    const sparse = await readWorld();
    assert(sparse.version === planted.version && sparse.relief === planted.relief, 'Changer la densité a refait le relief');
    assert(sparse.instances > 0, 'Plus aucune plante à densité 0,2');

    // Graine : nouveau relief, collider compris, et voiture reposée au départ.
    saveLevel((next) => {
      next.terrain.seed = 4242;
    });
    await page.waitForFunction((version) => window.__SANDBOX__.terrain.version === version + 1, sparse.version, { timeout: patient(10_000) });
    await waitSteps(page, 60);
    const reseeded = await readWorld();
    assert(Math.abs(reseeded.relief - planted.relief) > 0.2, 'Le relief est le même avec une autre graine');
    assert(reseeded.instances > sparse.instances * 2, "La végétation n'a pas repoussé");
    assert(Math.abs(reseeded.above) < 0.15, `Voiture à ${reseeded.above.toFixed(2)} m du nouveau sol`);
    await page.screenshot({ path: capture('-graine') });

    writeFileSync(file, original);
    writeFileSync(levelFile, originalLevel);
    await page.waitForFunction(
      () => window.__SANDBOX__.physics.gravity === -14 && window.__SANDBOX__.level.data.terrain.seed === 7,
      null,
      { timeout: patient(10_000) },
    );
    assert((await problem.count()) === 0, "Le message d'erreur reste affiché après correction");
    assert(await page.evaluate(() => window.__samepage === true), 'La page a été rechargée');
    return [
      `gravité, soleil et caméra appliqués en ${delay} ms, sans rechargement`,
      `densité : ${planted.instances} puis ${sparse.instances} plantes, relief intact`,
      `graine : nouveau relief, ${reseeded.instances} plantes, voiture posée au départ`,
      'erreurs de saisie signalées, dernières valeurs valides conservées',
    ];
  });

  /** Relief, lumière et objets d'un niveau chargé, lus à l'identique dans l'éditeur et dans le jeu. */
  const readLevelState = (page, from) =>
    page.evaluate((name) => {
      const { level } = name === 'editor' ? window.__EDITOR__.stage : window.__SANDBOX__;
      if (level.physics) level.reset(); // Les caisses ont pu se tasser : on compare les places de départ.
      const { terrain, atmosphere: { sun, sunDirection } } = level;
      const heights = [];
      for (let x = -200; x <= 200; x += 12.5) for (let z = -200; z <= 200; z += 12.5) heights.push(terrain.height(x, z));
      return {
        heights,
        sun: [...sunDirection.toArray(), sun.color.getHexString(), sun.intensity],
        objects: level.objects.map(({ id, object }) => {
          object.updateMatrixWorld(true);
          return [id, ...object.matrixWorld.elements];
        }),
        triggers: level.data.triggers,
        vegetation: level.data.vegetation,
      };
    }, from);

  const openEditor = async (page, gameUrl) => {
    await page.goto(`${gameUrl}editor.html?quality=low&debug`);
    await page.waitForFunction(() => window.__EDITOR__ !== undefined, null, { timeout: patient(45_000) }).catch(async () => {
      throw new Error(`Éditeur indisponible : ${await page.locator('body').innerText()}`);
    });
  };
  const waitFrames = (page, count) =>
    page.evaluate(async (total) => {
      for (let i = 0; i < total; i += 1) await new Promise(requestAnimationFrame);
    }, count);

  const EDITOR_SCREEN = { width: 1280, height: 760 };
  // Petite fenêtre pour manipuler, grande pour les captures : sans GPU, chaque image coûte sa surface.
  const editorOptions = { viewport: { width: 860, height: 480 }, permissions: ['clipboard-read', 'clipboard-write'] };
  const editor = () => scenario('Éditeur de niveaux /editor.html', editorOptions, async (page, context) => {
    const { gameUrl } = editorServer;
    const levelFile = join(EDITED_COPY, 'public', 'level.json');
    const readDraft = () => page.evaluate(() => window.__EDITOR__.level);
    const frames = (count) => waitFrames(page, count);
    await openEditor(page, gameUrl);
    const opened = await readDraft();

    // Une caisse est ajoutée au centre de la vue, puis manipulée à la souris avec la poignée.
    await page.locator('[data-asset="demo/crate"]').click();
    await page.waitForFunction(() => window.__EDITOR__.stage.level.objects.length === 6);
    await page.locator('#items button', { hasText: 'crate-1' }).click();
    await frames(3);
    const added = (await readDraft()).objects.at(-1);
    const view = await page.locator('#view').boundingBox();
    const [centerX, centerY] = [view.x + view.width / 2, view.y + view.height / 2];
    const drag = async (dx, dy) => {
      await page.mouse.move(centerX, centerY);
      await frames(2);
      await page.mouse.down();
      await page.mouse.move(centerX + dx, centerY + dy, { steps: 4 });
      await frames(2);
      await page.mouse.up();
      await frames(2);
    };
    const pickItem = (name) => page.locator('#items button', { hasText: name }).click();
    await drag(110, 0);
    const moved = (await readDraft()).objects.at(-1);
    const shift = Math.hypot(moved.position[0] - added.position[0], moved.position[2] - added.position[2]);
    assert(shift > 0.5 && moved.position[1] === 0, `Caisse mal déplacée : ${JSON.stringify(moved)}`);
    await pickItem('crate-1'); // recentre la vue sur l'objet
    await page.keyboard.press('r');
    await frames(3);
    await drag(60, 0);
    const turned = (await readDraft()).objects.at(-1);
    assert(turned.rotation?.some((value) => Math.abs(value) > 3), `Caisse non tournée : ${JSON.stringify(turned)}`);
    await page.keyboard.press('e');
    await frames(3);
    await drag(60, -40);
    const scaled = (await readDraft()).objects.at(-1);
    assert(scaled.scale?.every((value) => value > 1.3 && value < 2.5), `Caisse non redimensionnée : ${JSON.stringify(scaled)}`);
    assert(JSON.stringify((await readDraft()).objects.slice(0, 5)) === JSON.stringify(opened.objects), 'Des objets non touchés ont changé');

    await page.keyboard.press('Control+z');
    assert((await readDraft()).objects.at(-1).scale === undefined, "Ctrl + Z n'annule pas l'échelle");
    await page.keyboard.press('Control+Shift+z');
    assert(JSON.stringify((await readDraft()).objects.at(-1)) === JSON.stringify(scaled), "L'échelle n'est pas rétablie");

    // Zones, relief et lumière.
    await page.getByRole('button', { name: 'Zone de déclenchement' }).click();
    await page.getByRole('button', { name: 'Zone de végétation' }).click();
    await page.getByLabel('Relief').selectOption('collines');
    await page.getByLabel('Graine').fill('42');
    await page.getByLabel('Graine').press('Enter');
    await page.getByLabel('Ambiance').selectOption('midi');
    await page.getByLabel('Hauteur soleil').fill('40');
    await page.waitForFunction(() => {
      const { terrain, lighting } = window.__EDITOR__.stage.level.data;
      return terrain.preset === 'collines' && terrain.seed === 42 && lighting.preset === 'midi' && lighting.sunElevation === 40;
    });
    await page.setViewportSize(EDITOR_SCREEN);
    await pickItem('crate-1');
    await frames(3);
    await page.screenshot({ path: capture('-editeur') });

    // Export : le fichier téléchargé et le presse-papiers portent le même texte, relu et validé.
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Exporter level.json' }).click()]);
    const exported = readFileSync(await download.path(), 'utf8');
    await page.locator('#status', { hasText: 'copié dans le presse-papiers' }).waitFor({ timeout: patient(5000) });
    // Le presse-papiers de Windows rend les fins de ligne en CRLF.
    const clipboard = (await page.evaluate(() => navigator.clipboard.readText())).replaceAll('\r\n', '\n');
    assert(clipboard === exported, 'Le presse-papiers diffère du fichier');
    assert(download.suggestedFilename() === 'level.json', `Fichier nommé ${download.suggestedFilename()}`);
    const schema = JSON.parse(readFileSync(join(ROOT, 'engine', 'level', 'level.schema.json'), 'utf8'));
    const validate = new Ajv2020({ allErrors: true, strict: false }).compile(schema);
    assert(validate(JSON.parse(exported)), `Export refusé par le schéma : ${JSON.stringify(validate.errors)}`);
    writeFileSync(join(OUT, 'level.exporte.json'), exported);

    // Le fichier exporté, posé dans le jeu, redonne exactement ce que montrait l'éditeur.
    const shown = await readLevelState(page, 'editor');
    writeFileSync(levelFile, exported);
    const player = await context.newPage();
    const playerErrors = [];
    player.on('console', (message) => message.type() === 'error' && playerErrors.push(message.text()));
    player.on('pageerror', (error) => playerErrors.push(error.message));
    await openGame(player, gameUrl, '&quality=low');
    const loaded = await readLevelState(player, 'game');
    for (const part of Object.keys(shown)) {
      assert(JSON.stringify(shown[part]) === JSON.stringify(loaded[part]), `« ${part} » diffère entre l'éditeur et le jeu`);
    }
    // La voiture se place devant la caisse posée dans l'éditeur, pour la voir sur la capture.
    await player.evaluate(([x, , z]) => {
      const { vehicle, terrain, rig } = window.__SANDBOX__;
      vehicle.body.teleport({ x: x + 1.5, y: terrain.height(x + 1.5, z - 9) + 0.5, z: z - 9 }, { x: 0, y: 0, z: 0, w: 1 });
      rig.snap();
    }, scaled.position);
    await waitSteps(player, 40);
    await player.screenshot({ path: capture('-niveau-exporte') });
    assert(playerErrors.length === 0, `Erreurs dans le jeu : ${playerErrors.join(' ; ')}`);
    await player.close();
    return [
      `caisse ajoutée, déplacée de ${shift.toFixed(1)} m, tournée et redimensionnée à la souris ; annuler et rétablir`,
      'export : fichier et presse-papiers identiques, valides pour level.schema.json (Ajv)',
      `jeu chargé avec l'export : ${shown.heights.length} hauteurs, soleil et ${shown.objects.length} objets identiques à l'éditeur`,
    ];
  });

  /** « Tester » : le vrai jeu démarre avec le brouillon, puis disparaît sans laisser de mémoire. */
  const editorTest = () => scenario('Éditeur : tester le niveau et revenir', { viewport: EDITOR_SCREEN }, async (page, context) => {
    await openEditor(page, studioServer.gameUrl);
    await page.getByLabel('Ambiance').selectOption('midi');
    await page.locator('[data-asset="demo/crate"]').click();
    await page.waitForFunction(() => window.__EDITOR__.stage.level.objects.length === 6);
    const draft = await page.evaluate(() => window.__EDITOR__.level);
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    const readMemory = async () => {
      // Deux passages : les objets à finaliseur ne partent qu'au second.
      for (let i = 0; i < 2; i += 1) {
        await cdp.send('HeapProfiler.collectGarbage');
        await page.waitForTimeout(150);
      }
      const { metrics } = await cdp.send('Performance.getMetrics');
      const read = (name) => metrics.find((metric) => metric.name === name).value;
      return { frames: read('Frames'), documents: read('Documents'), listeners: read('JSEventListeners'), heapMb: read('JSHeapUsedSize') / 1e6 };
    };
    const memory = [await readMemory()];
    const playButton = page.locator('#play');
    for (let cycle = 1; cycle <= TEST_CYCLES; cycle += 1) {
      await playButton.click();
      const handle = await page.waitForSelector('#test');
      const game = await handle.contentFrame();
      await handle.dispose(); // sinon ce script garderait lui-même le cadre en mémoire
      await game.waitForFunction(() => (window.__ENGINE__?.stats.steps ?? 0) > 20 && window.__SANDBOX__, null, { timeout: patient(45_000) });
      if (cycle === 1) {
        assert(JSON.stringify(await game.evaluate(() => window.__SANDBOX__.level.data)) === JSON.stringify(draft), "Le jeu testé n'a pas reçu le brouillon");
        const paused = await page.evaluate(() => window.__ENGINE__.stats.steps);
        await waitFrames(page, 5);
        assert((await page.evaluate(() => window.__ENGINE__.stats.steps)) === paused, "L'éditeur tourne encore pendant le test");
        await page.screenshot({ path: capture('-editeur-test') });
        await page.setViewportSize(SMALL);
      }
      if (cycle % 2) await playButton.click();
      else await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#test'));
      memory.push(await readMemory());
    }
    const [atRest, first, last] = [memory[0], memory[1], memory.at(-1)];
    const trace = memory.map(({ frames: count, documents, listeners, heapMb }) => `${count}/${documents}/${listeners}/${heapMb.toFixed(1)}`).join(' → ');
    assert(last.frames === atRest.frames, `Cadres de test non libérés : ${trace}`);
    assert(last.documents <= first.documents && last.listeners <= first.listeners, `Pages de test non libérées : ${trace}`);
    assert(last.heapMb - first.heapMb < 5, `Mémoire en hausse à chaque test : ${trace}`);
    const before = await page.evaluate(() => window.__ENGINE__.stats.steps);
    await page.waitForFunction((steps) => window.__ENGINE__.stats.steps > steps, before, { timeout: patient(10_000) });
    return [
      "le jeu testé reçoit le niveau en cours, l'éditeur se met en pause puis reprend",
      `${TEST_CYCLES} allers-retours ; cadres/documents/écouteurs/Mo : ${trace}`,
    ];
  });

  /** Un modèle importé d'une bibliothèque Blender : trouvé dans la palette, posé, exporté, puis touché dans le jeu. */
  const library = () => scenario("Bibliothèque d'assets dans l'éditeur", { viewport: EDITOR_SCREEN }, async (page, context) => {
    const { gameUrl } = libraryServer;
    await openEditor(page, gameUrl);
    const shown = () => page.locator('#assets [data-asset]:visible').evaluateAll((cards) => cards.map((card) => card.dataset.asset));
    const total = (await shown()).length;
    assert(total === 6, `${total} modèles dans la palette au lieu de 6`);
    await page.getByLabel('Catégorie').selectOption('Scrapyard');
    const inCategory = (await shown()).join(', ');
    assert(inCategory === 'scrapyard/barrel-lamp, scrapyard/rusty-barrel', `Catégorie Scrapyard : ${inCategory}`);
    await page.getByLabel('Tag').selectOption('barrel');
    assert((await shown()).join() === 'scrapyard/rusty-barrel', `Tag barrel : ${await shown()}`);
    await page.getByLabel('Tag').selectOption('');
    await page.getByLabel('Rechercher un modèle').fill('introuvable');
    assert((await shown()).length === 0, 'La recherche ne filtre pas');
    await page.getByLabel('Rechercher un modèle').fill('RUSTY bar');
    assert((await shown()).join() === 'scrapyard/rusty-barrel', `Recherche : ${await shown()}`);

    const count = await page.evaluate(() => window.__EDITOR__.level.objects.length);
    await page.locator('[data-asset="scrapyard/rusty-barrel"]').click();
    await page.waitForFunction((before) => window.__EDITOR__.stage.level.objects.length === before + 1, count);
    await page.getByLabel('Rechercher un modèle').fill('');
    await page.waitForFunction(() => [...document.querySelectorAll('#assets [data-asset]:not([hidden]) img')].every((image) => image.naturalWidth === 256));
    await page.locator('#items button', { hasText: 'rusty-barrel-1' }).click();
    const view = await page.locator('#view').boundingBox();
    await page.mouse.move(view.x + view.width / 2, view.y + view.height / 3);
    for (let i = 0; i < 12; i += 1) await page.mouse.wheel(0, -240);
    await waitFrames(page, 10);
    await page.screenshot({ path: capture('-editeur-bibliotheque') });
    await page.getByLabel('Catégorie').selectOption('');

    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Exporter level.json' }).click()]);
    const exported = readFileSync(await download.path(), 'utf8');
    const placed = JSON.parse(exported).objects.at(-1);
    assert(placed.asset === './assets/library/scrapyard/rusty-barrel.glb', `Asset exporté : ${placed.asset}`);
    writeFileSync(join(LIBRARY_COPY, 'public', 'level.json'), exported);
    const before = await readLevelState(page, 'editor');
    await page.close();

    const player = await context.newPage();
    const errors = [];
    player.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
    player.on('pageerror', (error) => errors.push(error.message));
    await openGame(player, gameUrl, '&quality=low');
    const after = await readLevelState(player, 'game');
    assert(JSON.stringify(before.objects) === JSON.stringify(after.objects), "Le modèle n'est pas à la même place dans le jeu");
    // Un rayon tiré du ciel s'arrête sur le couvercle du bidon, et sur le sol juste à côté.
    const hits = await player.evaluate(([x, , z]) => {
      const { level, terrain } = window.__SANDBOX__;
      const height = (dx) => {
        const from = terrain.height(x + dx, z) + 20;
        const hit = level.physics.raycast({ x: x + dx, y: from, z }, { x: 0, y: -1, z: 0 }, 40);
        return from - hit.distance - terrain.height(x + dx, z);
      };
      return { top: height(0), beside: height(1) };
    }, placed.position);
    assert(Math.abs(hits.top - 0.88) < 0.05 && Math.abs(hits.beside) < 0.05, `Collider du bidon : ${JSON.stringify(hits)}`);
    await player.evaluate(([x, , z]) => {
      const { vehicle, terrain, rig } = window.__SANDBOX__;
      vehicle.body.teleport({ x: x + 2.5, y: terrain.height(x + 2.5, z - 1) + 0.5, z: z - 1 }, { x: 0, y: 0, z: 0, w: 1 });
      rig.snap();
    }, placed.position);
    await waitSteps(player, 40);
    await player.screenshot({ path: capture('-jeu-bibliotheque') });
    assert(errors.length === 0, `Erreurs dans le jeu : ${errors.join(' ; ')}`);
    return [
      `${total} modèles avec vignettes, filtrés par texte, catégorie et tag`,
      `bidon posé en 1 clic, exporté, retrouvé à la même place dans le jeu avec son collider (${hits.top.toFixed(2)} m de haut)`,
    ];
  });

  const libraryStudio = () => scenario("Bibliothèque d'assets dans la Chambre Noire", { viewport: { width: 960, height: 720 } }, async (page) => {
    await waitForStudio(page, libraryServer.url);
    await page.locator('#library summary', { hasText: 'Bibliothèque (6)' }).click();
    const names = await page.locator('#library [data-asset]').evaluateAll((cards) => cards.map((card) => card.dataset.asset));
    for (const name of names) {
      await page.locator(`#library [data-asset="${name}"]`).click();
      await waitForAsset(page);
    }
    await page.locator('#library [data-asset="scrapyard/barrel-lamp"]').click();
    await waitForAsset(page);
    await waitFrames(page, 3);
    await page.screenshot({ path: capture('-chambre-noire-bibliotheque') });
    const images = [];
    for (const lighting of ['neutral', 'golden', 'noon']) {
      await page.evaluate((id) => window.__STUDIO__.setLighting(id), lighting);
      images.push(await photograph(page));
      writeFileSync(capture(`-bibliotheque-${lighting}`), images.at(-1));
    }
    await assertAllDifferent(page, images, 0.03, 'éclairages');
    return [`${names.length} modèles ouverts depuis la galerie`, 'bidon importé vu sous les 3 éclairages'];
  });

  /** Lance des scénarios ensemble : réservé à ceux qui ne mesurent pas de cadence. */
  const together = async (runs) => {
    const results = await Promise.allSettled(runs.map((run) => run()));
    const failures = results.flatMap((result) => (result.status === 'rejected' ? [result.reason.message] : []));
    if (failures.length) throw new Error(failures.join('\n  '));
  };
  await throttled();
  if (IS_DEMO) {
    await together([vegetation('high', 5000, 14_000), vegetation('medium', 2500, 6000), vegetation('low', 500, 2000), relief]);
  }
  await together([highTier, deviceLoss, ...unsupported, ...(IS_DEMO ? [effects] : [])]);
  if (IS_DEMO) {
    await together([
      autoplay('desktop', { viewport: DESKTOP }),
      autoplay('mobile', PHONE),
      autoplay('petite-image', { viewport: TINY }),
    ]);
    const states = Object.entries(autoplays).map(([name, { state }]) => [name, JSON.stringify(state)]);
    for (const [name, state] of states) {
      assert(state === states[0][1], `Pilote automatique non reproductible : ${name} finit en ${state}, pas en ${states[0][1]}`);
    }
    console.log(`\n  ✓ ${states.length} passages à des cadences différentes, même état final au bit près`);
    writeFileSync(join(OUT, 'autoplay.json'), `${JSON.stringify(autoplays, null, 2)}\n`);
    // Seul : l'enregistrement se fait en temps réel et souffrirait d'une machine chargée.
    await clip();
  }

  // En dernier : ce scénario arrête le serveur pour prouver le fonctionnement hors ligne.
  // Chromium complet obligatoire : le « headless shell » par défaut ne signale jamais aucun
  // problème d'installation, même sans manifest.
  const bakedLight = () => scenario('Lumière précalculée dans la Chambre Noire', {}, async (page) => {
    const shoot = async (name, lightmap) => {
      const shot = await shootReferenceView(page, studioServer.url, SAMPLE, lightmap);
      if (!name) return shot;
      const path = capture(name);
      writeFileSync(path, shot.image);
      return { ...shot, path };
    };
    const dynamic = await shoot('-lumiere-dynamique', null);
    const baked = await shoot('-lumiere-precalculee', lightmapOf(SAMPLE.file));
    assert(baked.info.includes('lumière précalculée'), `Lightmap non chargée : ${baked.info}`);
    await assertAllDifferent(page, [dynamic.image, baked.image], 0.03, 'éclairages dynamique et précalculé');

    const absent = await shoot(null, `${lightmapOf(SAMPLE.file)}.absent`);
    assert(!absent.info.includes('lumière précalculée'), 'Une lightmap absente est annoncée comme chargée');
    const { mean } = await comparePixels(page, dynamic.image, absent.image);
    assert(mean === 0, `Sans lightmap, l'image s'écarte de l'éclairage dynamique (${mean.toFixed(3)} sur 255)`);

    const details = ['lightmap chargée et visible', 'lightmap absente : même image qu\'en éclairage dynamique'];
    const reference = SAMPLE.file.replace('.glb', '.reference.png');
    const scores = Object.entries({ dynamique: dynamic, precalculee: baked }).map(([name, { path }]) => {
      const run = runPython('compare.py', [path, reference, '--out', join(OUT, `ecart-${name}`)], { stdio: 'pipe' });
      return run?.status === 0 ? JSON.parse(run.stdout) : null;
    });
    if (scores.includes(null)) {
      return [...details, 'comparaison avec Cycles non faite : il faut Python 3 et « pip install -r tools/requirements.txt »'];
    }
    const [before, after] = scores;
    assert(after.status === 'pass' && after.psnr > before.psnr + 6, `Écart avec Cycles : ${after.psnr} dB, contre ${before.psnr} en dynamique`);
    return [...details, `écart avec Cycles : PSNR ${before.psnr} → ${after.psnr} dB, SSIM ${before.ssim} → ${after.ssim}`];
  });

  /** Le build livré aux joueurs, avec un décor en plus dans son niveau. */
  const bakedLevel = () => scenario('Décor à lumière précalculée dans le jeu', { serviceWorkers: 'block' }, async (page) => {
    const folder = join(ROOT, 'tools', 'samples');
    const requested = [];
    let isBroken = false;
    await page.route('**/level.json', async (route) => {
      const level = await (await route.fetch()).json();
      const { position: [x, , z] } = level.spawn;
      level.objects.push({ id: 'stand', asset: './assets/shelter.glb', lightmap: './assets/shelter.lightmap.json', position: [x, 0.1, z + 11] });
      await route.fulfill({ json: level });
    });
    await page.route('**/assets/shelter.*', (route) => {
      const name = new URL(route.request().url()).pathname.split('/').at(-1);
      requested.push(name);
      return isBroken && name.endsWith('.json') ? route.fulfill({ json: { version: 99 } }) : route.fulfill({ path: join(folder, name) });
    });
    const warnings = [];
    page.on('console', (message) => message.type() === 'warning' && warnings.push(message.text()));
    const open = async (name) => {
      requested.length = 0;
      await openGame(page, url, '&quality=low');
      const image = await page.screenshot({ path: capture(name) });
      return { image, files: requested.toSorted().join(', ') };
    };
    const baked = await open('-niveau-lumiere-precalculee');
    assert(baked.files === 'shelter.baked.glb, shelter.lightmap.json, shelter.lightmap.webp', `Fichiers chargés : ${baked.files}`);
    assert(!warnings.some((text) => text.includes('Lumière précalculée')), warnings.join(' ; '));
    isBroken = true;
    const fallback = await open('-niveau-lumiere-illisible');
    assert(fallback.files === 'shelter.glb, shelter.lightmap.json', `Fichiers chargés en repli : ${fallback.files}`);
    assert(warnings.some((text) => text.includes('champs invalides')), 'Aucun avertissement pour une lightmap illisible');
    await assertAllDifferent(page, [baked.image, fallback.image], 0.002, 'décors avec et sans lumière précalculée');
    return ['décor posé dans level.json avec sa lightmap', 'lightmap illisible : le jeu démarre en éclairage dynamique et le signale'];
  });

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
      timeout: patient(10_000),
    });
    const cdp = await context.newCDPSession(page);
    const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
    assert(
      installabilityErrors.length === 0,
      `PWA non installable : ${installabilityErrors.map((error) => error.errorId).join(', ')}`,
    );
    await page
      .waitForFunction(() => window.__installOffered === true, null, { timeout: patient(10_000) })
      .catch(() => {
        throw new Error("Le navigateur n'a pas proposé l'installation");
      });
    await closeServer();
    await openGame(page, url);
    return ["installation proposée par le navigateur (beforeinstallprompt)", 'le jeu redémarre serveur coupé'];
  });
  if (IS_DEMO) await together([controls, phone, hotReload, readable]);
  await together(IS_DEMO ? [bakedLight, bakedLevel] : [bakedLight]);
  await together([pwa, studio]);
  if (IS_DEMO) await together([editor, editorTest, library, libraryStudio]);

  console.log(`\n✓ Vérification réussie\n  Captures :\n    ${captures.join('\n    ')}`);
} catch (error) {
  console.error(`\n✗ Échec : ${error.message}`);
  process.exitCode = 1;
} finally {
  await closeServer();
  await studioServer?.close();
  await editorServer?.close();
  await libraryServer?.close();
  for (const copy of [GAME_COPY, EDITED_COPY, LIBRARY_COPY]) rmSync(copy, { recursive: true, force: true });
}
