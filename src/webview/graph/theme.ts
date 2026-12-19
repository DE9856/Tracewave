// Map colours from the active VS Code theme. Cytoscape doesn't understand every CSS colour form
// (VS Code variables are often #rrggbbaa), so each value is normalised through a probe element.

export interface ThemeColors {
  foreground: string;
  muted: string;
  fileBackground: string;
  fileBorder: string;
  functionBackground: string;
  functionForeground: string;
  functionBorder: string;
  edge: string;
  accent: string;
  /** One colour per thread (THREAD_COLOURS); the first is `accent`. */
  threads: string[];
  /** Heatmap fill. */
  heat: string;
  focus: string;
  fontFamily: string;
}

let probe: HTMLElement | undefined;

function cssColor(variables: string[], fallback: string): string {
  const style = getComputedStyle(document.body);
  const raw = variables.map((v) => style.getPropertyValue(v).trim()).find((v) => v !== '');
  probe ??= Object.assign(document.createElement('span'), { hidden: true });
  if (!probe.isConnected) document.body.appendChild(probe);
  probe.style.color = '';
  probe.style.color = raw ?? fallback;
  // Computed colours are always rgb()/rgba(), which Cytoscape parses.
  return getComputedStyle(probe).color || fallback;
}

export function readThemeColors(): ThemeColors {
  const style = getComputedStyle(document.body);
  return {
    foreground: cssColor(['--vscode-foreground'], '#cccccc'),
    muted: cssColor(['--vscode-descriptionForeground'], '#9d9d9d'),
    fileBackground: cssColor(
      ['--vscode-sideBar-background', '--vscode-editorWidget-background'],
      '#252526',
    ),
    fileBorder: cssColor(['--vscode-widget-border', '--vscode-panel-border'], '#3c3c3c'),
    functionBackground: cssColor(
      ['--vscode-button-secondaryBackground', '--vscode-input-background'],
      '#3a3d41',
    ),
    functionForeground: cssColor(
      ['--vscode-button-secondaryForeground', '--vscode-foreground'],
      '#ffffff',
    ),
    functionBorder: cssColor(['--vscode-contrastBorder', '--vscode-widget-border'], '#4a4a4a'),
    edge: cssColor(['--vscode-descriptionForeground'], '#8a8a8a'),
    accent: cssColor(['--vscode-charts-orange'], '#f2a33a'),
    threads: [
      cssColor(['--vscode-charts-orange'], '#f2a33a'),
      cssColor(['--vscode-charts-blue'], '#3794ff'),
      cssColor(['--vscode-charts-green'], '#89d185'),
      cssColor(['--vscode-charts-purple'], '#b180d7'),
      cssColor(['--vscode-charts-yellow'], '#cca700'),
    ],
    heat: cssColor(['--vscode-charts-red'], '#f14c4c'),
    focus: cssColor(['--vscode-focusBorder'], '#007fd4'),
    fontFamily: style.getPropertyValue('--vscode-font-family').trim() || 'sans-serif',
  };
}

/** Calls `onChange` when VS Code switches theme (it rewrites the body class). */
export function observeTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  return () => observer.disconnect();
}
