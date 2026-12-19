// CSS files are imported for their side effect; esbuild bundles them into dist/webview/main.css.
declare module '*.css';

// cytoscape-fcose ships no types.
declare module 'cytoscape-fcose' {
  import type { Ext } from 'cytoscape';
  const fcose: Ext;
  export default fcose;
}
