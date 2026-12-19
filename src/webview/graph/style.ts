import type cytoscape from 'cytoscape';
import type { ThemeColors } from './theme';

export const FUNCTION_HEIGHT = 22;
export const COLLAPSED_FILE_HEIGHT = 30;

/** Node width for a label, roughly 11px text plus padding. */
export function labelWidth(label: string): number {
  return Math.max(48, Math.round(label.length * 6.6 + 20));
}

/**
 * The map stylesheet. Activity is not styled here: the highlight engine draws it on an overlay
 * canvas, so the graph canvas does not redraw for every activity update.
 */
export function buildStyle(c: ThemeColors): cytoscape.StylesheetJson {
  return [
    {
      selector: 'node',
      style: {
        label: 'data(label)',
        'font-family': c.fontFamily,
        'font-size': 11,
        // Labels smaller than this on screen are unreadable anyway: skip drawing them.
        'min-zoomed-font-size': 6,
        color: c.functionForeground,
        'text-valign': 'center',
        'text-halign': 'center',
        shape: 'round-rectangle',
        width: 'data(w)',
        height: FUNCTION_HEIGHT,
        'background-color': c.functionBackground,
        'border-width': 1,
        'border-color': c.functionBorder,
      },
    },
    {
      selector: 'node[kind = "file"]',
      style: {
        'background-color': c.fileBackground,
        'background-opacity': 0.85,
        'border-color': c.fileBorder,
        color: c.muted,
        'font-size': 12,
        'text-valign': 'top',
        'text-margin-y': -4,
        padding: '14px',
      },
    },
    {
      selector: 'node[kind = "file"][?collapsed]',
      style: {
        color: c.foreground,
        'text-valign': 'center',
        'text-margin-y': 0,
        height: COLLAPSED_FILE_HEIGHT,
      },
    },
    {
      selector: 'node:selected',
      style: { 'border-color': c.focus, 'border-width': 2 },
    },
    {
      selector: 'edge',
      style: {
        width: 'mapData(weight, 1, 10, 1, 4)',
        'line-color': c.edge,
        'line-opacity': 0.5,
        'target-arrow-shape': 'triangle',
        'target-arrow-color': c.edge,
        'arrow-scale': 0.8,
        // Straight, so the activity overlay can trace an edge exactly from its two endpoints.
        'curve-style': 'straight',
      },
    },
    {
      selector: 'edge[origin = "runtime"]',
      style: { 'line-style': 'dashed' },
    },
  ];
}
