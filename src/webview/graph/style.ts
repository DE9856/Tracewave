import type cytoscape from 'cytoscape';
import { FONT, type ThemeColors } from './theme';

export const STATION_FONT = 15;
export const PLATE_FONT = 14;

let measureCtx: CanvasRenderingContext2D | null | undefined;

/** Width of `text` in the map's font, at zoom 1. */
export function measureText(text: string, kind: 'station' | 'plate'): number {
  measureCtx ??= document.createElement('canvas').getContext('2d');
  if (!measureCtx) return text.length * 7.5;
  // Stations turn bold while they run: leave room for that.
  measureCtx.font = `700 ${kind === 'plate' ? PLATE_FONT : STATION_FONT}px ${FONT}`;
  return measureCtx.measureText(text).width;
}

/**
 * Cytoscape holds the stations and name plates, for panning, zooming and pointing. They are
 * invisible: the map is drawn on the canvases below (track.ts) and above it (train.ts).
 */
export function buildStyle(c: ThemeColors): cytoscape.StylesheetJson {
  return [
    {
      selector: 'node',
      style: {
        shape: 'rectangle',
        width: 'data(w)',
        height: 'data(h)',
        'background-color': c.bg,
        'background-opacity': 0,
        'border-width': 0,
        'overlay-opacity': 0,
      },
    },
  ];
}
