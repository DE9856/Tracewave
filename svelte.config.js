// Shared by esbuild.mjs, svelte-check and eslint-plugin-svelte.
// CommonJS because package.json has no "type": "module" (the extension bundle is CJS).
module.exports = {
  compilerOptions: {
    runes: true,
  },
};
