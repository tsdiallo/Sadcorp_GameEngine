#!/usr/bin/env node
/**
 * Ouvre ou construit l'application Windows d'un jeu, autour du même build que le Web.
 *
 *   npm run dev:desktop                     jeu en développement, rechargé à chaud
 *   npm run dev:desktop -- --editor         éditeur de niveaux dans la fenêtre
 *   npm run build:desktop                   .exe et installeur, dans src-tauri/target/release/
 *   npm run build:desktop -- mon-jeu        autre jeu de games/ (ou variable GAME=mon-jeu)
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** Ce qui change d'un jeu à l'autre ; le reste est dans src-tauri/tauri.conf.json. */
export function desktopConfig(game, { page = 'index.html' } = {}) {
  const folder = join(ROOT, 'games', game);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(game) || !existsSync(join(folder, 'index.html'))) {
    throw new Error(`Jeu introuvable : games/${game}/index.html`);
  }
  const base = JSON.parse(readFileSync(join(ROOT, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  const manifestFile = join(folder, 'public', 'manifest.webmanifest');
  const name = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, 'utf8')).name : game;
  return {
    // Sert aussi de nom de fichier sous Windows.
    productName: name.replace(/[<>:"/\\|?*]/g, ' ').trim(),
    // Un identifiant par jeu : deux jeux installés ne partagent ni dossier ni sauvegardes.
    identifier: `com.sadcorp.${game}`,
    build: { frontendDist: `../dist/${game}` },
    app: { windows: [{ ...base.app.windows[0], title: name, url: page }] },
  };
}

function main() {
  const [command, ...args] = process.argv.slice(2);
  const isEditor = args.includes('--editor');
  const rest = args.filter((arg) => arg !== '--editor');
  const game = rest[0] && !rest[0].startsWith('-') ? rest.shift() : (process.env.GAME ?? 'sandbox-demo');
  if (isEditor && command !== 'dev') throw new Error("L'éditeur n'est pas livré aux joueurs : --editor va avec dev:desktop");
  const config = desktopConfig(game, isEditor ? { page: 'editor.html' } : {});
  const cli = createRequire(import.meta.url).resolve('@tauri-apps/cli/tauri.js');
  const { status } = spawnSync(process.execPath, [cli, command, '--config', JSON.stringify(config), ...rest], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, GAME: game },
  });
  process.exitCode = status ?? 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`✗ ${error.message}`);
    process.exitCode = 1;
  }
}
