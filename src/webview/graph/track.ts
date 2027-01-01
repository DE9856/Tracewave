import type cytoscape from 'cytoscape';
import type { NodeId } from '../../shared/model';
import type { Scene } from '../../shared/metro/scene';
import { dot, drawHub, drawName, drawPlate, Layer, strokeTrack } from './layer';
import { lineColour, type ThemeColors } from './theme';

/** The map at rest: lines, interchanges, stations and names. Redrawn only when it moves. */
export class TrackLayer {
  private readonly layer: Layer;
  private scene: Scene | undefined;

  constructor(
    private readonly cy: cytoscape.Core,
    container: HTMLElement,
    private readonly colors: () => ThemeColors,
    /** Stations the train layer names itself. */
    private readonly named: (id: NodeId) => boolean,
  ) {
    this.layer = new Layer(cy, container, 'below', () => this.draw());
  }

  setScene(scene: Scene): void {
    this.scene = scene;
    this.layer.redraw();
  }

  redraw(): void {
    this.layer.redraw();
  }

  dispose(): void {
    this.layer.dispose();
  }

  private draw(): boolean {
    const { scene } = this;
    if (!scene) return false;
    const { ctx } = this.layer;
    const c = this.colors();
    const zoom = this.cy.zoom();
    this.layer.map();
    for (const line of scene.lines) {
      strokeTrack(ctx, line.points, lineColour(c, line.colour).rest);
    }
    for (const hub of scene.hubs) if (this.layer.sees(hub.point)) drawHub(ctx, hub, c);
    for (const plate of scene.plates) {
      if (this.layer.sees(plate.point, 300)) drawPlate(ctx, plate, c, zoom);
    }
    for (const station of scene.stations.values()) {
      if (!this.layer.sees(station.point, 200)) continue;
      dot(ctx, station.point, 4, c.bg);
      if (scene.kind === 'functions' && !this.named(station.id)) {
        drawName(ctx, station, zoom, c.dim);
      }
    }
    return false;
  }
}
