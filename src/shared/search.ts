// Finding functions on the map by name: the search box (Ctrl+F in the map). Pure, so the ranking
// is unit-tested. Case is ignored. Better matches first:
//
//   exact name > name starts with it > a word in the name starts with it (snake_case, camelCase,
//   dotted parts: "sub" finds Order.subtotal and apply_subtotal) > name contains it >
//   the file path contains it > the letters appear in order in the name ("fmtm" → Formatter.money)
//
// Within a tier, shorter names come first, then by file and name, so results are stable.

import type { MapNode } from './model';

export interface SearchHit {
  node: MapNode;
  /** Lower is better: the tier above. */
  rank: number;
}

const EXACT = 0;
const PREFIX = 1;
const WORD = 2;
const CONTAINS = 3;
const PATH = 4;
const FUZZY = 5;

/** The functions (and files) matching `query`, best first, at most `limit`. */
export function searchNodes(nodes: Iterable<MapNode>, query: string, limit = 20): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (q === '') return [];
  const hits: SearchHit[] = [];
  for (const node of nodes) {
    if (node.external) continue;
    const rank = rankOf(node, q);
    if (rank !== undefined) hits.push({ node, rank });
  }
  hits.sort(
    (a, b) =>
      a.rank - b.rank ||
      a.node.name.length - b.node.name.length ||
      (a.node.file < b.node.file ? -1 : a.node.file > b.node.file ? 1 : 0) ||
      (a.node.name < b.node.name ? -1 : a.node.name > b.node.name ? 1 : 0),
  );
  return hits.slice(0, limit);
}

function rankOf(node: MapNode, q: string): number | undefined {
  const full = node.name.toLowerCase();
  // For a method, the method name alone counts as the name too ("total" finds Cart.total).
  const short = full.slice(full.lastIndexOf('.') + 1);
  if (full === q || short === q) return EXACT;
  if (full.startsWith(q) || short.startsWith(q)) return PREFIX;
  if (words(node.name).some((w) => w.startsWith(q))) return WORD;
  if (full.includes(q)) return CONTAINS;
  if (node.file.toLowerCase().includes(q)) return PATH;
  if (q.length >= 2 && inOrder(full, q)) return FUZZY;
  return undefined;
}

/** The words of a name, lower case: split at dots, underscores, dashes and camelCase humps. */
export function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[\s._\-$<>]+/)
    .filter((w) => w !== '')
    .map((w) => w.toLowerCase());
}

/** Whether the letters of `q` appear in `text` in order. */
function inOrder(text: string, q: string): boolean {
  let i = 0;
  for (const ch of text) {
    if (ch === q[i]) i++;
    if (i === q.length) return true;
  }
  return false;
}
