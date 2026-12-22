import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
// @ts-expect-error script JavaScript sans déclarations de types
import { findViolations } from '../scripts/check-boundaries.mjs';

let root = '';
const write = (path: string, code: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), code);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'boundaries-'));
  write('engine/index.ts', `export * as THREE from 'three/webgpu';`);
  write('games/a/main.ts', `import { THREE } from '@engine'; import './scene.ts';`);
});
afterEach(() => rmSync(root, { recursive: true }));

it("accepte l'API publique et les fichiers locaux", () => {
  expect(findViolations(root)).toEqual([]);
});

it.each([
  ['games/a/x.ts', `import { FixedLoop } from '../../engine/core/fixed-loop.ts';`],
  ['games/a/x.ts', `import type { Tier } from '@engine/gpu/quality';`],
  ['games/a/x.ts', `import * as THREE from 'three';`],
  ['games/a/x.ts', `export * from '../b/main.ts';`],
  ['games/a/x.ts', `const m = await import('../../engine/index.ts');`],
  ['studio/x.ts', `import { buildAsset } from '../engine/assets/build-asset.ts';`],
  ['editor/x.ts', `import { OrbitControls } from 'three/addons/controls/OrbitControls.js';`],
  ['engine/x.ts', `import '../games/a/main.ts';`],
])('refuse dans %s : %s', (file, code) => {
  write(file, code);
  expect(findViolations(root)).toHaveLength(1);
});
