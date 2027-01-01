import type cytoscape from 'cytoscape';
import {
  HUB,
  NAME_GAP,
  type Hub,
  type Plate,
  type Point,
  type Station,
} from '../../shared/metro/scene';
import { PLATE_FONT, STATION_FONT } from './style';
import { FONT, lineColour, type ThemeColors } from './theme';

/** Width of a line, in map units. */
export const TRACK = 14;
/** Names smaller than this on screen are left out. */
const SMALLEST = 7;

/** A canvas that covers the map and follows Cytoscape's pan and zoom. */
export class Layer {
  readonly ctx: CanvasRenderingContext2D;
  private readonly canvas: HTMLCanvasElement;
  private readonly resizeObserver: ResizeObserver;
  private frame = 0;
  private readonly schedule = (): void => {
    if (this.frame === 0) this.frame = requestAnimationFrame(this.run);
  };

  constructor(
    private readonly cy: cytoscape.Core,
    private readonly container: HTMLElement,
    place: 'below' | 'above',
    /** Draws one frame; true asks for another. */
    private readonly draw: () => boolean,
  ) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = place === 'below' ? 'map-track' : 'map-train';
    this.canvas.setAttribute('aria-hidden', 'true');
    if (place === 'below') container.prepend(this.canvas);
    else container.appendChild(this.canvas);
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Tracewave: 2D canvas unavailable');
    this.ctx = ctx;
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
    cy.on('render', this.schedule);
  }

  redraw(): void {
    this.schedule();
  }

  get width(): number {
    return this.container.clientWidth;
  }

  get height(): number {
    return this.container.clientHeight;
  }

  /** Map units → canvas pixels, until `screen()`. */
  map(): void {
    const ratio = window.devicePixelRatio || 1;
    const zoom = this.cy.zoom() * ratio;
    const pan = this.cy.pan();
    this.ctx.setTransform(zoom, 0, 0, zoom, pan.x * ratio, pan.y * ratio);
  }

  screen(): void {
    const ratio = window.devicePixelRatio || 1;
    this.ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  toScreen(p: Point): Point {
    const zoom = this.cy.zoom();
    const pan = this.cy.pan();
    return { x: p.x * zoom + pan.x, y: p.y * zoom + pan.y };
  }

  /** Whether a point is on screen, give or take `margin` pixels. */
  sees(p: Point, margin = 120): boolean {
    const { x, y } = this.toScreen(p);
    return x > -margin && y > -margin && x < this.width + margin && y < this.height + margin;
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    this.cy.off('render', this.schedule);
    this.resizeObserver.disconnect();
    this.canvas.remove();
  }

  private readonly run = (): void => {
    this.frame = 0;
    this.screen();
    this.ctx.clearRect(0, 0, this.width, this.height);
    if (this.draw()) this.schedule();
  };

  private resize(): void {
    const ratio = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.round(this.container.clientWidth * ratio));
    this.canvas.height = Math.max(1, Math.round(this.container.clientHeight * ratio));
    this.schedule();
  }
}

// ---- marks, in map units ----

export function strokeTrack(
  ctx: CanvasRenderingContext2D,
  points: readonly Point[],
  colour: string,
  width = TRACK,
): void {
  ctx.beginPath();
  points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.strokeStyle = colour;
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke();
}

export function drawHub(ctx: CanvasRenderingContext2D, hub: Hub, c: ThemeColors): void {
  ctx.beginPath();
  ctx.roundRect(hub.point.x - HUB / 2, hub.point.y - hub.height / 2, HUB, hub.height, HUB / 2);
  ctx.fillStyle = c.station;
  ctx.fill();
}

export function dot(ctx: CanvasRenderingContext2D, p: Point, radius: number, colour: string): void {
  ctx.beginPath();
  ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
  ctx.fillStyle = colour;
  ctx.fill();
}

export function drawPlate(
  ctx: CanvasRenderingContext2D,
  plate: Plate,
  c: ThemeColors,
  zoom: number,
): void {
  const colour = lineColour(c, plate.colour);
  ctx.beginPath();
  ctx.roundRect(plate.point.x - plate.width / 2, plate.point.y - 13, plate.width, 26, 3);
  ctx.fillStyle = colour.plate;
  ctx.fill();
  if (zoom * PLATE_FONT < SMALLEST) return;
  ctx.font = `700 ${PLATE_FONT}px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = colour.plateText;
  ctx.fillText(plate.text, plate.point.x, plate.point.y + 1);
}

/** A function's name above or below its station. */
export function drawName(
  ctx: CanvasRenderingContext2D,
  station: Station,
  zoom: number,
  colour: string,
  weight: 400 | 700 = 400,
): void {
  if (zoom * STATION_FONT < SMALLEST) return;
  ctx.font = `${weight} ${STATION_FONT}px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = colour;
  const offset = (station.side === 'up' ? -1 : 1) * (station.reach + NAME_GAP);
  ctx.fillText(station.label, station.point.x, station.point.y + offset);
}
