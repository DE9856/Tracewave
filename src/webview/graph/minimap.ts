import type cytoscape from 'cytoscape';
import type { NodeId } from '../../shared/model';
import { withAlpha, type ThemeColors } from './theme';

/**
 * A small overview of the whole map: top-level nodes as grey blocks, the ones with code running
 * in green, and the viewport as a white frame. Click or drag on it to move the view.
 */
export class Minimap {
  private readonly ctx: CanvasRenderingContext2D;
  private frame = 0;
  private scale = 1;
  private offset = { x: 0, y: 0 };
  private readonly onRender = (): void => this.schedule();
  private dragging = false;

  constructor(
    private readonly cy: cytoscape.Core,
    private readonly canvas: HTMLCanvasElement,
    private readonly colors: () => ThemeColors,
    /** Top-level nodes with code running in them. */
    private readonly hot: () => ReadonlySet<NodeId>,
  ) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Tracewave: 2D canvas unavailable');
    this.ctx = ctx;
    cy.on('render', this.onRender);
    canvas.addEventListener('pointerdown', this.onDown);
    canvas.addEventListener('pointermove', this.onMove);
    canvas.addEventListener('pointerup', this.onUp);
    canvas.addEventListener('pointercancel', this.onUp);
    this.schedule();
  }

  redraw(): void {
    this.schedule();
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    this.cy.off('render', this.onRender);
    this.canvas.removeEventListener('pointerdown', this.onDown);
    this.canvas.removeEventListener('pointermove', this.onMove);
    this.canvas.removeEventListener('pointerup', this.onUp);
    this.canvas.removeEventListener('pointercancel', this.onUp);
  }

  private schedule(): void {
    if (this.frame === 0) this.frame = requestAnimationFrame(this.draw);
  }

  private readonly draw = (): void => {
    this.frame = 0;
    const ratio = window.devicePixelRatio || 1;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (w === 0 || h === 0) return;
    if (this.canvas.width !== Math.round(w * ratio)) this.canvas.width = Math.round(w * ratio);
    if (this.canvas.height !== Math.round(h * ratio)) this.canvas.height = Math.round(h * ratio);
    const ctx = this.ctx;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const c = this.colors();
    const roots = this.cy.nodes().orphans();
    if (roots.empty()) return;
    const bb = roots.boundingBox({ includeLabels: false });
    const pad = 6;
    this.scale = Math.min((w - 2 * pad) / Math.max(1, bb.w), (h - 2 * pad) / Math.max(1, bb.h));
    this.offset = {
      x: pad + (w - 2 * pad - bb.w * this.scale) / 2 - bb.x1 * this.scale,
      y: pad + (h - 2 * pad - bb.h * this.scale) / 2 - bb.y1 * this.scale,
    };
    const hot = this.hot();
    roots.forEach((n) => {
      const b = n.boundingBox({ includeLabels: false });
      const on = hot.has(n.id());
      ctx.fillStyle = on ? withAlpha(c.path, 0.75) : withAlpha(c.dim, 0.35);
      ctx.fillRect(
        this.offset.x + b.x1 * this.scale,
        this.offset.y + b.y1 * this.scale,
        Math.max(1.5, b.w * this.scale),
        Math.max(1.5, b.h * this.scale),
      );
    });
    const ext = this.cy.extent();
    ctx.strokeStyle = withAlpha(c.text, 0.85);
    ctx.lineWidth = 1;
    ctx.strokeRect(
      Math.round(this.offset.x + ext.x1 * this.scale) + 0.5,
      Math.round(this.offset.y + ext.y1 * this.scale) + 0.5,
      Math.max(4, ext.w * this.scale),
      Math.max(4, ext.h * this.scale),
    );
  };

  private readonly onDown = (event: PointerEvent): void => {
    this.dragging = true;
    this.canvas.setPointerCapture(event.pointerId);
    this.centreAt(event);
  };

  private readonly onMove = (event: PointerEvent): void => {
    if (this.dragging) this.centreAt(event);
  };

  private readonly onUp = (event: PointerEvent): void => {
    this.dragging = false;
    if (this.canvas.hasPointerCapture(event.pointerId)) {
      this.canvas.releasePointerCapture(event.pointerId);
    }
  };

  private centreAt(event: PointerEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    const x = (event.clientX - rect.left - this.offset.x) / this.scale;
    const y = (event.clientY - rect.top - this.offset.y) / this.scale;
    const zoom = this.cy.zoom();
    this.cy.pan({ x: this.cy.width() / 2 - x * zoom, y: this.cy.height() / 2 - y * zoom });
  }
}
