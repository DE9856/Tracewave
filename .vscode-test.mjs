// @vscode/test-cli config: one entry per fixture workspace. Run with `npm run test:integration`
// (on headless Linux: `xvfb-run -a npm run test:integration`). VS Code is downloaded to .vscode-test/.
// Tests for a fixture live in out/test/integration/<fixture>/.
import { defineConfig } from '@vscode/test-cli';

const common = {
  version: 'stable',
  launchArgs: ['--disable-extensions', '--disable-workspace-trust'],
  mocha: { ui: 'bdd', timeout: 30_000 },
};

export default defineConfig(
  ['py-basic', 'ts-basic', 'node-debug'].map((fixture) => ({
    ...common,
    label: fixture,
    files: `out/test/integration/${fixture}/**/*.test.js`,
    workspaceFolder: `test/fixtures/${fixture}`,
  })),
);
