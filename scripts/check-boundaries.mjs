/**
 * Vérifie l'isolation moteur / jeux :
 *  - games/<jeu>/, studio/ et editor/ n'importent que `@engine` et leurs propres fichiers ;
 *  - engine/ n'importe que Three.js, Rapier et ses propres fichiers.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseSync } from 'vite';

const SOURCE = /\.[cm]?[jt]sx?$/;

/** Tous les modules référencés, imports de types et imports dynamiques compris. */
function importedModules(file, code) {
  const { module, errors } = parseSync(file, code);
  if (errors.length) throw new Error(`${file} : ${errors[0].message}`);
  return [
    ...module.staticImports.map((entry) => entry.moduleRequest.value),
    ...module.staticExports.flatMap(({ entries }) =>
      entries.flatMap((entry) => (entry.moduleRequest ? [entry.moduleRequest.value] : [])),
    ),
    ...module.dynamicImports.map(({ moduleRequest: { start, end } }) => {
      const source = code.slice(start, end);
      return /^(['"`])[^'"`$]*\1$/.test(source) ? source.slice(1, -1) : source;
    }),
  ];
}

export function findViolations(root) {
  const violations = [];
  const check = (zone, isAllowedPackage) => {
    const zoneRoot = join(root, zone);
    for (const entry of readdirSync(zoneRoot, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !SOURCE.test(entry.name)) continue;
      const file = join(entry.parentPath, entry.name);
      for (const specifier of new Set(importedModules(file, readFileSync(file, 'utf8')))) {
        const allowed = specifier.startsWith('.')
          ? resolve(dirname(file), specifier).startsWith(zoneRoot + sep)
          : isAllowedPackage(specifier);
        if (!allowed) violations.push(`${relative(root, file)} importe « ${specifier} »`);
      }
    }
  };

  check('engine', (name) => name === 'three' || name.startsWith('three/') || name === '@dimforge/rapier3d-compat');
  for (const tool of ['studio', 'editor']) if (existsSync(join(root, tool))) check(tool, (name) => name === '@engine');
  for (const game of readdirSync(join(root, 'games'), { withFileTypes: true })) {
    if (game.isDirectory()) check(join('games', game.name), (name) => name === '@engine');
  }
  return violations;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const violations = findViolations(fileURLToPath(new URL('..', import.meta.url)));
  if (violations.length) {
    console.error(`✗ Isolation moteur / jeux non respectée :\n  ${violations.join('\n  ')}`);
    process.exit(1);
  }
  console.log('✓ Isolation moteur / jeux respectée');
}
