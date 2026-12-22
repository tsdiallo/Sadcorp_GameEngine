/** Lance un outil Python de tools/ avec le Python de la machine : `py` sous Windows, `python3` ailleurs. */
import { NO_PYTHON, runPython } from './visual-diff.mjs';

const [script, ...args] = process.argv.slice(2);
const run = runPython(script, args, { stdio: 'inherit' });
if (!run) console.error(`✗ ${NO_PYTHON}`);
process.exitCode = run ? (run.status ?? 1) : 1;
