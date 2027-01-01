// Builds Tracewave.
//   node esbuild.mjs               extension + webview (dev: sourcemaps, no minify)
//   node esbuild.mjs --production  extension + webview, minified, no sourcemaps
//   node esbuild.mjs --watch       extension + webview, rebuild on change (used by F5)
//   node esbuild.mjs --tests       unit + integration tests → out/test
import { rm } from 'node:fs/promises';
import * as esbuild from 'esbuild';
import sveltePlugin from 'esbuild-svelte';
import svelteConfig from './svelte.config.js';

const args = new Set(process.argv.slice(2));
const production = args.has('--production');
const watch = args.has('--watch');
const tests = args.has('--tests');

let activeBuilds = 0;

/** Prints markers and one-line errors that the VS Code "npm: watch" problem matcher understands. */
const problemMatcherPlugin = {
  name: 'problem-matcher',
  setup(build) {
    build.onStart(() => {
      // Several builds share these markers: print them once for the whole set.
      if (watch && activeBuilds++ === 0) console.log('[watch] build started');
    });
    build.onEnd((result) => {
      for (const { text, location } of result.errors) {
        const where = location
          ? `${location.file}:${location.line}:${location.column}`
          : 'unknown:0:0';
        console.error(`ERROR ${where}: ${text}`);
      }
      if (watch && --activeBuilds === 0) console.log('[watch] build finished');
    });
  },
};

/** @type {esbuild.BuildOptions} */
const common = {
  bundle: true,
  minify: production,
  sourcemap: !production,
  sourcesContent: false,
  logLevel: 'silent',
  plugins: [problemMatcherPlugin],
};

/** @type {esbuild.BuildOptions[]} */
const appBuilds = [
  {
    ...common,
    entryPoints: ['src/extension.ts'],
    outfile: 'dist/extension.js',
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['vscode'],
  },
  {
    // The Node tracer: loaded into the user's program with --require (see src/node-tracer).
    ...common,
    entryPoints: {
      preload: 'src/node-tracer/preload.ts',
      worker: 'src/node-tracer/worker.ts',
    },
    outdir: 'dist/node-tracer',
    outExtension: { '.js': '.cjs' },
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    sourcemap: false,
  },
  {
    ...common,
    entryPoints: { main: 'src/webview/main.ts' },
    outdir: 'dist/webview',
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
    mainFields: ['svelte', 'browser', 'module', 'main'],
    // Bundled fonts (media/fonts) are copied next to main.css, which refers to them.
    loader: { '.woff2': 'file' },
    assetNames: '[name]',
    conditions: ['svelte', 'browser', production ? 'production' : 'development'],
    plugins: [
      sveltePlugin({
        compilerOptions: { ...svelteConfig.compilerOptions, css: 'external', dev: !production },
      }),
      problemMatcherPlugin,
    ],
  },
];

/** @type {esbuild.BuildOptions[]} */
const testBuilds = [
  {
    ...common,
    entryPoints: ['test/unit/**/*.test.ts', 'test/integration/**/*.test.ts'],
    outbase: 'test',
    outdir: 'out/test',
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    sourcemap: 'inline',
    external: ['vscode', 'mocha'],
  },
];

const builds = tests ? testBuilds : appBuilds;

// Stale bundles of deleted or moved tests would still be picked up by the test runners.
if (tests) await rm('out/test', { recursive: true, force: true });

if (watch) {
  for (const options of builds) {
    const ctx = await esbuild.context(options);
    await ctx.watch();
  }
} else {
  const results = await Promise.allSettled(builds.map((options) => esbuild.build(options)));
  if (results.some((r) => r.status === 'rejected')) process.exit(1);
}
