/**
 * Compare le rendu WebGPU d'un décor à une image de référence calculée par Cycles.
 *
 *   npm run visual-diff                                     exemple fourni, sans Blender
 *   npm run visual-diff -- decor.glb --light golden --render-reference     autre décor, avec Blender
 *
 * Le décor est photographié deux fois : éclairage dynamique, puis lumière précalculée si elle existe.
 * Résultats dans artifacts/visual-diff/. Mode d'emploi : tools/README.md.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { LIGHTINGS, photograph, startStudioServer, waitForAsset, waitForStudio } from './contact-sheet.mjs';
import { assert, devFileUrl, WEBGPU_ARGS } from './lib.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const SAMPLE = { file: join(ROOT, 'tools', 'samples', 'shelter.glb'), light: 'golden', view: 'front' };
const SIZE = { width: 960, height: 540 };

const beside = (file, suffix) => file.replace(/\.glb$/i, suffix);
export const lightmapOf = (file) => beside(file, '.lightmap.json');

/** Photographie un décor comme Cycles le fera : objet immobile, sol uni. `lightmap` : fichier du disque ou `null`. */
export async function shootReferenceView(page, studioUrl, { file, light, view }, lightmap) {
  await page.setViewportSize(SIZE);
  const query = new URLSearchParams({ asset: devFileUrl(file), ...(lightmap ? { lightmap: devFileUrl(lightmap) } : {}) });
  await waitForStudio(page, `${studioUrl}&${query}`);
  const info = await waitForAsset(page);
  await page.evaluate(([lighting, angle]) => {
    window.__STUDIO__.setLighting(lighting);
    window.__STUDIO__.setView(angle);
    window.__STUDIO__.setReference(true);
  }, [light, view]);
  const image = await photograph(page);
  const shot = await page.evaluate(() => window.__STUDIO__.describeShot());
  return { image, info, shot: { size: [SIZE.width, SIZE.height], ...shot } };
}

/** Lance un script Python du dossier tools/. Retourne son code de sortie, ou `null` si Python est introuvable. */
export function runPython(script, args, options = {}) {
  const commands = [process.env.PYTHON, ...(process.platform === 'win32' ? ['py', 'python'] : ['python3', 'python'])];
  for (const command of commands.filter(Boolean)) {
    const { error, status, stdout } = spawnSync(command, [join(ROOT, 'tools', script), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...options });
    // Sous Windows, `python` peut être un raccourci vers le Microsoft Store : il répond 9009.
    if (!error && status !== 9009) return { status, stdout };
  }
  return null;
}

export const NO_PYTHON = 'Python 3 est introuvable. Installe-le depuis https://www.python.org/downloads/, ou indique son chemin dans la variable PYTHON.';

const USAGE = `Usage : npm run visual-diff -- [decor.glb] [options]
  --light <${Object.keys(LIGHTINGS).join('|')}>     éclairage (${SAMPLE.light} par défaut)
  --view <front|back|left|right|three-quarter>   angle (${SAMPLE.view} par défaut)
  --reference <image.png>            référence (<decor>.reference.png par défaut)
  --render-reference                 recalcule la référence avec Blender
  --strict                           échoue si la lumière précalculée reste sous les seuils`;

async function main() {
  let options;
  try {
    options = parseArgs({
      allowPositionals: true,
      options: {
        light: { type: 'string', default: SAMPLE.light },
        view: { type: 'string', default: SAMPLE.view },
        reference: { type: 'string' },
        'render-reference': { type: 'boolean', default: false },
        strict: { type: 'boolean', default: false },
      },
    });
    assert(options.positionals.length <= 1, 'Indique un seul fichier .glb.');
    assert(Object.hasOwn(LIGHTINGS, options.values.light), `Éclairage inconnu : ${options.values.light}`);
  } catch (error) {
    console.error(`${error.message}\n\n${USAGE}`);
    process.exitCode = 2;
    return;
  }
  const { light, view, strict } = options.values;
  const file = resolve(options.positionals[0] ?? SAMPLE.file);
  assert(existsSync(file), `Fichier introuvable : ${file}`);
  const reference = resolve(options.values.reference ?? beside(file, '.reference.png'));
  const out = join(ROOT, 'artifacts', 'visual-diff', basename(file, '.glb'));
  mkdirSync(out, { recursive: true });

  const lightmap = lightmapOf(file);
  const shots = { dynamique: null };
  if (existsSync(lightmap)) {
    const baked = JSON.parse(readFileSync(lightmap, 'utf8'));
    if (baked.light === light && baked.heading === 0) shots.precalculee = lightmap;
    else console.log(`! Lumière précalculée ignorée : elle vaut pour « ${baked.light} » à ${baked.heading}°, pas pour « ${light} » à 0°.`);
  }

  const server = await startStudioServer();
  let browser;
  try {
    browser = await chromium.launch({ args: WEBGPU_ARGS });
    for (const [name, map] of Object.entries(shots)) {
      const page = await browser.newPage();
      const { image, shot } = await shootReferenceView(page, server.url, { file, light, view }, map);
      writeFileSync(join(out, `${name}.png`), image);
      writeFileSync(join(out, 'camera.json'), `${JSON.stringify(shot, null, 2)}\n`);
      await page.close();
    }
  } finally {
    await browser?.close();
    await server.close();
  }

  if (options.values['render-reference']) {
    const made = runPython('bake_cycles.py', [file, '--light', light, '--camera', join(out, 'camera.json'), '--reference', reference], { stdio: 'inherit' });
    assert(made, NO_PYTHON);
    if (made.status !== 0) throw new Error('La référence n\'a pas pu être calculée.');
  }
  assert(existsSync(reference), `Pas d'image de référence : ${reference}\n  Ajoute --render-reference pour la calculer avec Blender.`);

  const reports = {};
  for (const name of Object.keys(shots)) {
    const folder = join(out, name);
    const result = runPython('compare.py', [join(out, `${name}.png`), reference, '--out', folder]);
    assert(result, NO_PYTHON);
    if (result.status !== 0) throw new Error('La comparaison a échoué.');
    reports[name] = JSON.parse(result.stdout);
  }
  const labels = { dynamique: 'Éclairage dynamique', precalculee: 'Lumière précalculée' };
  console.log(`Écart avec Cycles, ${basename(file)}, « ${light} »`);
  for (const [name, { psnr, ssim, status }] of Object.entries(reports)) {
    console.log(`  ${labels[name]} : PSNR ${psnr ?? '∞'} dB, SSIM ${ssim}, ${status}`);
    console.log(`    ${relative(process.cwd(), join(out, name, 'diff.png'))}`);
  }
  if (strict && Object.values(reports).at(-1).status !== 'pass') process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main().catch((error) => {
    console.error(`✗ ${error.message}`);
    process.exitCode = 1;
  });
}
