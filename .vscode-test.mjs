// @vscode/test-cli config: one entry per fixture workspace. Run with `npm run test:integration`
// (on headless Linux: `xvfb-run -a npm run test:integration`). VS Code is downloaded to .vscode-test/.
import { defineConfig } from '@vscode/test-cli';

export default defineConfig([
  {
    label: 'smoke',
    files: 'out/test/integration/**/*.test.js',
    workspaceFolder: 'test/fixtures/py-basic',
    version: 'stable',
    launchArgs: ['--disable-extensions', '--disable-workspace-trust'],
    mocha: { ui: 'bdd', timeout: 30_000 },
  },
]);
