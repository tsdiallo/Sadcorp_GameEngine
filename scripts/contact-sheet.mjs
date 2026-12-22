/** Planche-contact PNG d'un asset .glb : 6 angles photographiés dans la Chambre Noire. */
import { mkdirSync, readFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { inspectAsset } from '../tools/inspect-asset.ts';
import { assert, WEBGPU_ARGS } from './lib.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ANGLES = {
  front: 'Face (+Z)',
  back: 'Dos (−Z)',
  left: 'Gauche (+X)',
  right: 'Droite (−X)',
  'three-quarter': '3/4 haut',
  top: 'Dessus (face vers le bas)',
};
export const LIGHTINGS = {
  neutral: 'Studio neutre',
  golden: 'Soleil rasant doré',
  noon: 'Midi extérieur net',
};
const TILE = { width: 640, height: 480 };

/**
 * Serveur de développement : seul à servir la Chambre Noire et le rechargement de `config.json`.
 * `gameRoot` sert une autre copie du jeu ; elle est alors surveillée.
 */
export async function startStudioServer(gameRoot) {
  // `preview()`, s'il a tourné dans ce processus, a laissé NODE_ENV sur « production ».
  process.env.NODE_ENV = 'development';
  const server = await createServer({
    configFile: join(ROOT, 'vite.config.ts'),
    logLevel: 'warn',
    ...(gameRoot
      ? { root: gameRoot, server: { fs: { allow: [ROOT, gameRoot] } } }
      : { server: { hmr: false, watch: null } }),
  });
  await server.listen();
  const gameUrl = server.resolvedUrls.local[0];
  return { gameUrl, url: `${gameUrl}studio.html?quality=high`, close: () => server.close() };
}

/** Ouvre la Chambre Noire et y charge un fichier du disque. */
export async function openInStudio(page, url, file) {
  await waitForStudio(page, url);
  await page.locator('#file').setInputFiles(file);
  return waitForAsset(page);
}

export async function waitForStudio(page, url) {
  await page.goto(url);
  await page
    .waitForFunction(() => window.__STUDIO__ !== undefined, null, { timeout: 60_000 })
    .catch(async () => {
      throw new Error(`Chambre Noire indisponible : ${await page.locator('#stage').innerText()}`);
    });
}

/** Attend le modèle demandé et retourne sa description. */
export async function waitForAsset(page) {
  const info = page.locator('#info:is([data-state=ready], [data-state=error])');
  await info.waitFor({ timeout: 60_000 });
  const text = await info.innerText();
  assert((await info.getAttribute('data-state')) === 'ready', text);
  return text;
}

/** Photographie la scène sans l'interface, une fois le dernier réglage affiché. */
export async function photograph(page) {
  await page.evaluate(async () => {
    document.body.classList.add('capture');
    for (let i = 0; i < 3; i += 1) await new Promise(requestAnimationFrame);
  });
  const image = await page.screenshot();
  await page.evaluate(() => document.body.classList.remove('capture'));
  return image;
}

const escapeHtml = (text) =>
  String(text).replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);

function sheetHtml(report, lighting, tiles) {
  const number = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 });
  const { width, height, depth } = report.dimensions;
  const facts = [
    `${[width, height, depth].map((value) => number.format(value)).join(' × ')} m`,
    `${number.format(report.triangles)} triangles`,
    `${number.format(report.sizeMb)} Mo`,
    LIGHTINGS[lighting],
  ];
  const alerts = report.alerts.map(({ message }) => `<li>${escapeHtml(message)}</li>`).join('');
  return `<!doctype html><meta charset="utf-8"><style>
    body { margin: 0; padding: 28px; background: #14161a; color: #f1f3f6; font: 22px/1.4 system-ui, sans-serif; }
    header { display: flex; justify-content: space-between; align-items: baseline; gap: 32px; margin-bottom: 20px; }
    h1 { margin: 0; font-size: 34px; }
    p { margin: 0; color: #c3c9d4; }
    ul { margin: 0 0 20px; color: #ffc46b; }
    main { display: grid; grid-template-columns: repeat(3, ${TILE.width}px); gap: 16px; }
    figure { margin: 0; }
    img { display: block; width: 100%; }
    figcaption { padding: 8px 2px 0; }
  </style>
  <header><h1>${escapeHtml(report.file)}</h1><p>${facts.map(escapeHtml).join(' · ')}</p></header>
  ${alerts && `<ul>${alerts}</ul>`}
  <main>${tiles
    .map(({ label, image }) => {
      const source = `data:image/png;base64,${image.toString('base64')}`;
      return `<figure><img src="${source}" alt=""><figcaption>${label}</figcaption></figure>`;
    })
    .join('')}</main>`;
}

/** `page` doit montrer la Chambre Noire avec l'asset chargé. Retourne les vues capturées. */
export async function renderContactSheet(page, report, out, lighting = 'neutral') {
  await page.setViewportSize(TILE);
  await page.evaluate((id) => window.__STUDIO__.setLighting(id), lighting);
  const tiles = [];
  for (const [view, label] of Object.entries(ANGLES)) {
    await page.evaluate((id) => window.__STUDIO__.setView(id), view);
    tiles.push({ label, image: await photograph(page) });
  }

  const sheet = await page.context().newPage();
  await sheet.setViewportSize({ width: TILE.width * 3 + 88, height: 400 });
  await sheet.setContent(sheetHtml(report, lighting, tiles));
  mkdirSync(dirname(out), { recursive: true });
  await sheet.screenshot({ path: out, fullPage: true });
  await sheet.close();
  return tiles;
}

const USAGE = `Usage : npm run contact-sheet -- <fichier.glb> [options]
  --light <${Object.keys(LIGHTINGS).join('|')}>  éclairage (neutral par défaut)
  --out <fichier.png>            destination (artifacts/contact-sheets/<nom>.png par défaut)`;

async function main() {
  let args;
  try {
    args = parseArgs({
      allowPositionals: true,
      options: { light: { type: 'string', default: 'neutral' }, out: { type: 'string' } },
    });
    assert(args.positionals.length === 1, 'Indique un fichier .glb.');
    assert(Object.hasOwn(LIGHTINGS, args.values.light), `Éclairage inconnu : ${args.values.light}`);
  } catch (error) {
    console.error(`${error.message}\n\n${USAGE}`);
    process.exitCode = 2;
    return;
  }

  const file = resolve(args.positionals[0]);
  const name = basename(file, extname(file));
  const out = resolve(args.values.out ?? join(ROOT, 'artifacts', 'contact-sheets', `${name}.png`));

  const report = await inspectAsset(basename(file), readFileSync(file));
  assert(report.status !== 'error', report.alerts.map(({ message }) => message).join('\n'));

  const server = await startStudioServer();
  let browser;
  try {
    browser = await chromium.launch({ args: WEBGPU_ARGS });
    const context = await browser.newContext({ viewport: TILE });
    const page = await context.newPage();
    await openInStudio(page, server.url, file);
    await renderContactSheet(page, report, out, args.values.light);
    for (const { message } of report.alerts) console.log(`! ${message}`);
    console.log(`✓ Planche-contact : ${out}`);
  } finally {
    await browser?.close();
    await server.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main().catch((error) => {
    console.error(`✗ ${error.message}`);
    process.exitCode = 1;
  });
}
