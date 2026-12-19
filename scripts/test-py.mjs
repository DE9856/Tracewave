// Runs the Python tracer tests with python/ on PYTHONPATH, finding an interpreter on any OS.
// Override the interpreter with the TRACEWAVE_PYTHON environment variable.
// With --bench, runs the tracer overhead benchmark instead (test/python/bench_tracer.py).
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

const args = process.argv.includes('--bench')
  ? ['test/python/bench_tracer.py']
  : ['-m', 'unittest', 'discover', '-s', 'test/python', '-v'];

for (const python of candidates) {
  const result = spawnSync(python, args, {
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
