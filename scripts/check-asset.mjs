/**
 * Rapport JSON sur un asset .glb.
 * Code de sortie : 0 si `ok` ou `warning`, 1 si `error`, 2 si la commande est mal appelée.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';
import { DEFAULT_BUDGET, inspectAsset } from '../tools/inspect-asset.ts';

const USAGE = `Usage : npm run -s check-asset -- <fichier.glb> [options]
  --max-triangles <n>  budget de triangles (${DEFAULT_BUDGET.maxTriangles} par défaut)
  --max-mb <n>         budget de poids en Mo (${DEFAULT_BUDGET.maxBytes / 1e6} par défaut)
  --out <fichier>      écrit aussi le rapport dans un fichier`;

function fail(message) {
  console.error(`${message}\n\n${USAGE}`);
  process.exit(2);
}

function positive(value, fallback, option) {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!(number > 0)) fail(`Valeur invalide pour ${option} : ${value}`);
  return number;
}

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: {
      'max-triangles': { type: 'string' },
      'max-mb': { type: 'string' },
      out: { type: 'string' },
    },
  });
} catch (error) {
  fail(error.message);
}
const { values, positionals } = args;
if (positionals.length !== 1) fail('Indique un fichier .glb.');

let bytes;
try {
  bytes = readFileSync(positionals[0]);
} catch (error) {
  fail(`Lecture impossible : ${error.message}`);
}

const report = await inspectAsset(basename(positionals[0]), bytes, {
  maxTriangles: positive(values['max-triangles'], DEFAULT_BUDGET.maxTriangles, '--max-triangles'),
  maxBytes: positive(values['max-mb'], DEFAULT_BUDGET.maxBytes / 1e6, '--max-mb') * 1e6,
});
const json = JSON.stringify(report, null, 2);
if (values.out) writeFileSync(values.out, `${json}\n`);
console.log(json);
process.exitCode = report.status === 'error' ? 1 : 0;
