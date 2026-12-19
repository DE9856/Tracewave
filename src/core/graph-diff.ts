// Difference between two graphs, as a graph/patch payload, so the webview keeps its layout when
// a few files change instead of re-rendering everything.

import type { Graph, MapEdge, MapNode } from '../shared/model';
import type { GraphPatchMessage } from '../shared/protocol';

export type GraphPatch = Omit<GraphPatchMessage, 'type'>;

function sameNode(a: MapNode, b: MapNode): boolean {
  return (
    a.kind === b.kind &&
    a.file === b.file &&
    a.name === b.name &&
    a.parent === b.parent &&
    a.external === b.external &&
    a.range?.[0] === b.range?.[0] &&
    a.range?.[1] === b.range?.[1]
  );
}

function sameEdge(a: MapEdge, b: MapEdge): boolean {
  return a.from === b.from && a.to === b.to && a.origin === b.origin && a.weight === b.weight;
}

export function diffGraphs(before: Graph, after: Graph): GraphPatch {
  const oldNodes = new Map(before.nodes.map((n) => [n.id, n]));
  const newNodes = new Map(after.nodes.map((n) => [n.id, n]));
  const oldEdges = new Map(before.edges.map((e) => [e.id, e]));
  const newEdges = new Map(after.edges.map((e) => [e.id, e]));

  const patch: GraphPatch = {};
  const removeNodes = [...oldNodes.keys()].filter((id) => !newNodes.has(id));
  const addNodes = after.nodes.filter((n) => {
    const old = oldNodes.get(n.id);
    return !old || !sameNode(old, n);
  });
  const removeEdges = [...oldEdges.keys()].filter((id) => !newEdges.has(id));
  const addEdges = after.edges.filter((e) => {
    const old = oldEdges.get(e.id);
    return !old || !sameEdge(old, e);
  });
  if (removeNodes.length > 0) patch.removeNodes = removeNodes;
  if (addNodes.length > 0) patch.addNodes = addNodes;
  if (removeEdges.length > 0) patch.removeEdges = removeEdges;
  if (addEdges.length > 0) patch.addEdges = addEdges;
  return patch;
}

export function isEmptyPatch(patch: GraphPatch): boolean {
  return !patch.addNodes && !patch.removeNodes && !patch.addEdges && !patch.removeEdges;
}
