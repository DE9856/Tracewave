import type cytoscape from 'cytoscape';
import { METRICS } from '../../shared/module-layout';
import type { ThemeColors } from './theme';

let measureCtx: CanvasRenderingContext2D | null | undefined;

/** Width of `text` in the map's fonts (chips use the mono font, headers the head font). */
export function measureText(text: string, kind: 'chip' | 'head', colors: ThemeColors): number {
  measureCtx ??= document.createElement('canvas').getContext('2d');
  if (!measureCtx) return text.length * 7;
  measureCtx.font = kind === 'chip' ? `11px ${colors.fontMono}` : `600 12px ${colors.fontHead}`;
  return measureCtx.measureText(text).width;
}

/**
 * The map stylesheet: what Cytoscape draws (chip bodies, labels, traces). Module panels are drawn
 * on the underlay and activity on the overlay, so this never changes while code runs.
 */
export function buildStyle(c: ThemeColors): cytoscape.StylesheetJson {
  return [
    {
      selector: 'node',
      style: {
        label: 'data(label)',
        'font-family': c.fontMono,
        'font-size': 11,
        // Labels smaller than this on screen are unreadable anyway: skip drawing them.
        'min-zoomed-font-size': 7,
        color: c.text,
        'text-valign': 'center',
        'text-halign': 'center',
        'text-margin-x': 'data(tx)' as unknown as number,
        shape: 'cut-rectangle',
        width: 'data(w)',
        height: METRICS.chipHeight,
        'background-color': c.chip,
        'border-width': 1,
        'border-color': c.chipBorder,
        'overlay-opacity': 0,
      },
    },
    {
      // Collapsed file: a single module tile.
      selector: 'node[kind = "file"]',
      style: {
        'font-family': c.fontHead,
        'font-size': 12,
        'font-weight': 600,
        color: c.text,
        height: METRICS.collapsedHeight,
        'text-margin-x': 0,
        'background-color': c.bg,
        'border-color': c.border,
      },
    },
    {
      // Expanded file: Cytoscape keeps it for layout, dragging and double-click, but the panel is
      // drawn on the underlay. Its invisible label reserves the header strip at the top.
      selector: 'node:parent',
      style: {
        shape: 'rectangle',
        label: 'data(slabel)',
        'font-size': 17,
        'text-opacity': 0,
        'text-valign': 'top',
        'text-halign': 'center',
        'text-margin-x': 0,
        'compound-sizing-wrt-labels': 'include',
        padding: `${METRICS.pad}px`,
        'background-opacity': 0,
        'border-width': 0,
      },
    },
    {
      selector: 'node:selected',
      style: { 'border-color': c.focus, 'border-width': 1.5 },
    },
    {
      selector: 'node:parent:selected',
      style: { 'border-width': 0 },
    },
    {
      selector: 'edge',
      style: {
        width: 'mapData(weight, 1, 10, 1.1, 3)',
        'line-color': c.edge,
        // Circuit traces: horizontal-first with rounded corners, a pad at the caller's end.
        'curve-style': 'taxi',
        'taxi-direction': 'horizontal',
        'taxi-turn': '50%',
        'taxi-turn-min-distance': 10,
        'taxi-radius': 8,
        'source-arrow-shape': 'circle',
        'source-arrow-color': c.edge,
        'target-arrow-shape': 'triangle',
        'target-arrow-color': c.edge,
        'arrow-scale': 0.5,
      } as cytoscape.Css.Edge,
    },
    {
      // Calls inside one module loop out to the right of its chips.
      selector: 'edge.intra',
      style: {
        'curve-style': 'unbundled-bezier',
        'control-point-distances': 'data(cpd)',
        'control-point-weights': 0.5,
        'source-endpoint': '50% 0%',
        'target-endpoint': '50% 0%',
      } as cytoscape.Css.Edge,
    },
    {
      // Calls between modules: traces routed around other modules (module-layout.ts).
      selector: 'edge.routed',
      style: {
        'curve-style': 'round-segments',
        'segment-distances': 'data(sd)',
        'segment-weights': 'data(sw)',
        'segment-radii': [6],
        'edge-distances': 'node-position',
      } as cytoscape.Css.Edge,
    },
    {
      selector: 'edge[origin = "runtime"]',
      style: { 'line-style': 'dashed', 'line-dash-pattern': [5, 4] } as cytoscape.Css.Edge,
    },
  ];
}
