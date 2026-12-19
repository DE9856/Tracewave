// The map's console palette. The map is a black console whatever the VS Code theme, except in
// high-contrast themes, where it takes the theme's own colours and drops glows and particles.
// Cytoscape doesn't parse every CSS colour form, so theme variables go through a probe element.

export const FONT_HEAD = "'Chakra Petch', 'Segoe UI', sans-serif";
export const FONT_MONO = "'Martian Mono', 'Cascadia Mono', Consolas, monospace";

export interface ThemeColors {
  highContrast: boolean;
  bg: string;
  panel: string;
  header: string;
  border: string;
  text: string;
  dim: string;
  chip: string;
  chipBorder: string;
  edge: string;
  /** The running path (thread 0) and the first thread colour. */
  path: string;
  /** Outline of the running function. */
  running: string;
  particle: string;
  error: string;
  /** A function that looks stuck (a hint, so not red). */
  warn: string;
  /** One colour per thread (THREAD_COLOURS); the first is `path`. Red is kept for errors. */
  threads: string[];
  /** Heatmap scale, cool to hot. */
  heat: string[];
  /** Recently run: hot to cooled. */
  fade: string[];
  focus: string;
  /** The colour of thread 0. */
  accent: string;
  fontHead: string;
  fontMono: string;
}

const CONSOLE: Omit<ThemeColors, 'highContrast'> = {
  bg: '#08090b',
  panel: 'rgba(255,255,255,0.028)',
  header: 'rgba(255,255,255,0.05)',
  border: '#3d434d',
  text: '#eceff3',
  dim: '#6f7682',
  chip: '#121418',
  chipBorder: '#3a4049',
  edge: '#4a515c',
  path: '#3be38b',
  running: '#ffffff',
  particle: '#eafff2',
  error: '#ff4d5e',
  warn: '#ffd23f',
  threads: ['#3be38b', '#f5b942', '#5ac8fa', '#c084fc', '#ff9f6b'],
  heat: ['#2b3038', '#2f6b4a', '#3be38b', '#eafff2'],
  fade: ['#3be38b', '#2f6b4a', '#4a515c'],
  focus: '#eceff3',
  accent: '#3be38b',
  fontHead: FONT_HEAD,
  fontMono: FONT_MONO,
};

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

export function isHighContrast(): boolean {
  const c = document.body.classList;
  return c.contains('vscode-high-contrast') || c.contains('vscode-high-contrast-light');
}

export function readThemeColors(): ThemeColors {
  if (!isHighContrast()) return { ...CONSOLE, highContrast: false };
  const fg = cssColor(['--vscode-foreground'], '#ffffff');
  const bg = cssColor(['--vscode-editor-background'], '#000000');
  const border = cssColor(['--vscode-contrastBorder'], fg);
  const active = cssColor(['--vscode-contrastActiveBorder', '--vscode-focusBorder'], '#f38518');
  const error = cssColor(['--vscode-errorForeground'], '#f48771');
  return {
    highContrast: true,
    bg,
    panel: bg,
    header: bg,
    border,
    text: fg,
    dim: fg,
    chip: bg,
    chipBorder: border,
    edge: border,
    path: active,
    running: active,
    particle: active,
    error,
    warn: active,
    threads: [active, fg, active, fg, active],
    heat: [bg, border, active, active],
    fade: [active, border, border],
    focus: active,
    accent: active,
    fontHead: FONT_HEAD,
    fontMono: FONT_MONO,
  };
}

/** Calls `onChange` when VS Code switches theme (it rewrites the body class). */
export function observeTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  return () => observer.disconnect();
}

/** `rgba()` of a `#rrggbb` or `rgb()` colour with the given alpha. */
export function withAlpha(color: string, alpha: number): string {
  if (color.startsWith('#') && color.length === 7) {
    const n = parseInt(color.slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
  }
  const m = /rgba?\(([^)]+)\)/.exec(color);
  if (m) {
    const [r, g, b] = (m[1] ?? '').split(',').map((s) => s.trim());
    return `rgba(${r},${g},${b},${alpha})`;
  }
  return color;
}

/** A colour on a multi-stop scale, t in 0..1 (interpolated when the stops are `#rrggbb`). */
export function onScale(stops: readonly string[], t: number): string {
  const k = Math.max(0, Math.min(1, t));
  if (stops.length < 2 || !stops.every((s) => /^#[0-9a-f]{6}$/i.test(s))) {
    return stops[Math.round(k * (stops.length - 1))] ?? '#000000';
  }
  const x = k * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  const a = parseInt((stops[i] as string).slice(1), 16);
  const b = parseInt((stops[i + 1] as string).slice(1), 16);
  const f = x - i;
  const ch = (shift: number): number =>
    Math.round(((a >> shift) & 255) + (((b >> shift) & 255) - ((a >> shift) & 255)) * f);
  return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
}
