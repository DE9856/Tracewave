import type cytoscape from 'cytoscape';
import type { NodeId } from '../../shared/model';
import { METRICS } from '../../shared/module-layout';
import type { ThemeColors } from './theme';

/**
 * Draws the file modules (panel, header strip, file name, stats) on a canvas below Cytoscape.
 * Cytoscape keeps an invisible compound node per expanded file for layout, dragging and
 * double-click; this canvas gives it its look. It redraws only when Cytoscape renders.
 */
export class ModuleUnderlay {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private frame = 0;
  private readonly resizeObserver: ResizeObserver;
  private readonly onRender = (): void => this.schedule();

  constructor(
    private readonly cy: cytoscape.Core,
    container: HTMLElement,
    private readonly colors: () => ThemeColors,
    /** Calls per node in this run, for the header stats. */
    private readonly calls: () => ReadonlyMap<NodeId, number>,
  ) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'module-underlay';
    this.canvas.setAttribute('aria-hidden', 'true');
    container.prepend(this.canvas);
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Tracewave: 2D canvas unavailable');
    this.ctx = ctx;
    this.resizeObserver = new ResizeObserver(() => this.resize(container));
    this.resizeObserver.observe(container);
    this.resize(container);
    cy.on('render', this.onRender);
  }

  redraw(): void {
    this.schedule();
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    this.cy.off('render', this.onRender);
    this.resizeObserver.disconnect();
    this.canvas.remove();
  }

  private schedule(): void {
    if (this.frame === 0) this.frame = requestAnimationFrame(this.draw);
  }

  private resize(container: HTMLElement): void {
    const ratio = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.round(container.clientWidth * ratio));
    this.canvas.height = Math.max(1, Math.round(container.clientHeight * ratio));
    this.ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.schedule();
  }

  private readonly draw = (): void => {
    this.frame = 0;
    const ctx = this.ctx;
    const c = this.colors();
    const zoom = this.cy.zoom();
    const width = this.canvas.width / (window.devicePixelRatio || 1);
    const height = this.canvas.height / (window.devicePixelRatio || 1);
    ctx.clearRect(0, 0, width, height);
    const calls = this.calls();
    const showText = zoom * 12 >= 7;
    const cut = 10 * zoom;

    this.cy.nodes(':parent').forEach((module) => {
      if (!module.visible()) return;
      const bb = module.renderedBoundingBox({ includeLabels: true, includeOverlays: false });
      if (bb.x2 < 0 || bb.y2 < 0 || bb.x1 > width || bb.y1 > height) return;
      const kids = module.children();
      let firstTop = Infinity;
      let total = 0;
      kids.forEach((k) => {
        firstTop = Math.min(firstTop, k.renderedBoundingBox({ includeLabels: false }).y1);
        total += calls.get(k.id()) ?? 0;
      });
      const headerBottom = Math.min(bb.y2, firstTop - METRICS.pad * zoom * 0.6);
      const w = bb.x2 - bb.x1;

      // Panel: faint glass fill, thin graphite outline, cut top-left and bottom-right corners.
      ctx.save();
      cutRect(ctx, bb.x1, bb.y1, w, bb.y2 - bb.y1, cut);
      ctx.fillStyle = c.panel;
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = c.border;
      ctx.stroke();
      // Header strip.
      ctx.beginPath();
      ctx.moveTo(bb.x1 + cut, bb.y1);
      ctx.lineTo(bb.x2, bb.y1);
      ctx.lineTo(bb.x2, headerBottom);
      ctx.lineTo(bb.x1, headerBottom);
      ctx.lineTo(bb.x1, bb.y1 + cut);
      ctx.closePath();
      ctx.fillStyle = c.header;
      ctx.fill();
      if (showText) {
        const mid = (bb.y1 + headerBottom) / 2;
        const path = String(module.data('name') ?? module.id());
        const slash = path.lastIndexOf('/');
        const folder = path.slice(0, slash + 1);
        const base = path.slice(slash + 1);
        const mono = `${(9.5 * zoom).toFixed(1)}px ${c.fontMono}`;
        const head = `600 ${(12 * zoom).toFixed(1)}px ${c.fontHead}`;
        ctx.textBaseline = 'middle';
        ctx.font = head;
        const nameWidth = ctx.measureText(base).width;
        ctx.font = mono;
        // "5 fn  843 calls", shortened to "5 fn  843" when the name needs the room.
        let stats = `${kids.length} fn`;
        if (total > 0) {
          const long = `${stats}  ${formatCount(total)} calls`;
          stats =
            ctx.measureText(long).width + nameWidth + 30 * zoom <= w
              ? long
              : `${stats}  ${formatCount(total)}`;
        }
        const statsWidth = ctx.measureText(stats).width;
        ctx.fillStyle = c.dim;
        ctx.textAlign = 'right';
        ctx.fillText(stats, bb.x2 - 9 * zoom, mid);
        // File name in the head font; its folder before it, dimmed, when there is room.
        const left = bb.x1 + 11 * zoom;
        const room = bb.x2 - 9 * zoom - statsWidth - 10 * zoom - left;
        ctx.textAlign = 'left';
        ctx.font = head;
        const baseWidth = ctx.measureText(base).width;
        let x = left;
        if (folder) {
          ctx.font = mono;
          const folderWidth = ctx.measureText(folder).width;
          if (folderWidth + baseWidth <= room) {
            ctx.fillStyle = c.dim;
            ctx.fillText(folder, x, mid + 0.5);
            x += folderWidth;
          }
          ctx.font = head;
        }
        ctx.fillStyle = c.text;
        ctx.fillText(fit(ctx, base, room - (x - left)), x, mid);
      }
      ctx.restore();
    });
  };
}

export function cutRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  c: number,
): void {
  const k = Math.min(c, w / 3, h / 3);
  ctx.beginPath();
  ctx.moveTo(x + k, y);
  ctx.lineTo(x + w, y);
  ctx.lineTo(x + w, y + h - k);
  ctx.lineTo(x + w - k, y + h);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x, y + k);
  ctx.closePath();
}

/** Shortens `text` from the left (keeping the file name) to fit `max` pixels. */
function fit(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text;
  let s = text;
  while (s.length > 4 && ctx.measureText(`…${s}`).width > max) s = s.slice(1);
  return `…${s}`;
}

export function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}
