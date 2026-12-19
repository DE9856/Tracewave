// Runs the Python tracer tests with python/ on PYTHONPATH, finding an interpreter on any OS.
// Override the interpreter with the TRACEWAVE_PYTHON environment variable.
import { spawnSync } from 'node:child_process';
import { delimiter } from 'node:path';

const candidates = process.env.TRACEWAVE_PYTHON
  ? [process.env.TRACEWAVE_PYTHON]
  : process.platform === 'win32'
    ? ['python', 'py']
    : ['python3', 'python'];

const env = {
  ...process.env,
  PYTHONPATH: ['python', process.env.PYTHONPATH].filter(Boolean).join(delimiter),
  PYTHONDONTWRITEBYTECODE: '1',
};

for (const python of candidates) {
  const result = spawnSync(python, ['-m', 'unittest', 'discover', '-s', 'test/python', '-v'], {
    stdio: 'inherit',
    env,
  });
  if (result.error) continue; // not found or not runnable: try the next candidate
  process.exit(result.status ?? 1);
}

console.error(
  `No Python interpreter found (tried: ${candidates.join(', ')}). Set TRACEWAVE_PYTHON.`,
);
process.exit(1);
