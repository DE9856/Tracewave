// The map's colours: one line colour per file (or folder) on a plain ground, in a dark and a light
// version. High-contrast themes use the theme's own colours instead.

export const FONT = "'Archivo', 'Segoe UI', system-ui, sans-serif";

export interface ThemeColors {
  highContrast: boolean;
  bg: string;
  text: string;
  dim: string;
  /** Interchanges and the train's ring. */
  station: string;
  error: string;
  /** Error text: readable on the ground. */
  errorText: string;
  warn: string;
  good: string;
  lines: LineColour[];
}

export interface LineColour {
  /** While code runs on it. */
  lit: string;
  /** At rest. */
  rest: string;
  plate: string;
  plateText: string;
}

/** Share of a line's own colour while nothing runs on it; the rest is the ground. */
const REST = 0.34;

const line = (bg: string, lit: string, plate = lit, plateText = '#111111'): LineColour => ({
  lit,
  rest: mix(lit, bg, REST),
  plate,
  plateText,
});

// Arcade: bright lines on deep violet, or deeper ones on near-white. Red is kept for errors.
const DARK_GROUND = '#120b24';
const LIGHT_GROUND = '#fbf9ff';

const DARK: ThemeColors = {
  highContrast: false,
  bg: DARK_GROUND,
  text: '#ffffff',
  dim: '#a99fc4',
  station: '#ffffff',
  error: '#ff4b3e',
  errorText: '#ff8a80',
  warn: '#ffe14d',
  good: '#3ef0b0',
  lines: [
    line(DARK_GROUND, '#ff4fa3'),
    line(DARK_GROUND, '#21d4fd'),
    line(DARK_GROUND, '#b6f23c'),
    line(DARK_GROUND, '#ff9a3d'),
    line(DARK_GROUND, '#9d7bff'),
    line(DARK_GROUND, '#3ef0b0'),
    line(DARK_GROUND, '#ffe14d'),
    line(DARK_GROUND, '#f08cff'),
  ],
};

const LIGHT: ThemeColors = {
  highContrast: false,
  bg: LIGHT_GROUND,
  text: '#1a1030',
  dim: '#645a7d',
  station: '#1a1030',
  error: '#d92d20',
  errorText: '#c4281c',
  warn: '#8a5a00',
  good: '#007a59',
  lines: [
    line(LIGHT_GROUND, '#e8308a', '#c9186c', '#ffffff'),
    line(LIGHT_GROUND, '#00a5d1', '#00718f', '#ffffff'),
    line(LIGHT_GROUND, '#7cb800', '#4b7300', '#ffffff'),
    line(LIGHT_GROUND, '#f07800', '#a85400', '#ffffff'),
    line(LIGHT_GROUND, '#7a4dff', '#6a3df0', '#ffffff'),
    line(LIGHT_GROUND, '#00b383', '#007a59', '#ffffff'),
    line(LIGHT_GROUND, '#e6b800'),
    line(LIGHT_GROUND, '#c54fe0', '#9a2bb5', '#ffffff'),
  ],
};

let probe: HTMLElement | undefined;

function cssColor(variables: string[], fallback: string): string {
  const style = getComputedStyle(document.body);
  const raw = variables.map((v) => style.getPropertyValue(v).trim()).find((v) => v !== '');
  probe ??= Object.assign(document.createElement('span'), { hidden: true });
  if (!probe.isConnected) document.body.appendChild(probe);
  probe.style.color = '';
  probe.style.color = raw ?? fallback;
  // Computed colours are always rgb()/rgba(), which canvas and Cytoscape both parse.
  return getComputedStyle(probe).color || fallback;
}

function bodyHas(...names: string[]): boolean {
  return names.some((name) => document.body.classList.contains(name));
}

export function readThemeColors(): ThemeColors {
  if (!bodyHas('vscode-high-contrast', 'vscode-high-contrast-light')) {
    return bodyHas('vscode-light') ? LIGHT : DARK;
  }
  const fg = cssColor(['--vscode-foreground'], '#ffffff');
  const bg = cssColor(['--vscode-editor-background'], '#000000');
  const border = cssColor(['--vscode-contrastBorder'], fg);
  const active = cssColor(['--vscode-contrastActiveBorder', '--vscode-focusBorder'], '#f38518');
  const error = cssColor(['--vscode-errorForeground'], '#f48771');
  return {
    highContrast: true,
    bg,
    text: fg,
    dim: fg,
    station: fg,
    error,
    errorText: error,
    warn: active,
    good: fg,
    lines: [{ lit: active, rest: border, plate: fg, plateText: bg }],
  };
}

export function lineColour(c: ThemeColors, index: number): LineColour {
  return c.lines[index % c.lines.length] as LineColour;
}

/** Calls `onChange` when VS Code switches theme (it rewrites the body class). */
export function observeTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  return () => observer.disconnect();
}

/** `share` of colour `a` over `b`, both `#rrggbb`. */
function mix(a: string, b: string, share: number): string {
  const x = parseInt(a.slice(1), 16);
  const y = parseInt(b.slice(1), 16);
  const channel = (shift: number): number =>
    Math.round(((x >> shift) & 255) * share + ((y >> shift) & 255) * (1 - share));
  return `rgb(${channel(16)},${channel(8)},${channel(0)})`;
}
