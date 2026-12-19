import * as assert from 'node:assert/strict';
import type { MapNode } from '../../src/shared/model';
import { searchNodes, words } from '../../src/shared/search';

const fn = (file: string, name: string): MapNode => ({
  id: `${file}::${name}`,
  kind: 'function',
  file,
  name,
  parent: file,
  range: [0, 1],
});

const nodes: MapNode[] = [
  { id: 'shop/cart.py', kind: 'file', file: 'shop/cart.py', name: 'cart.py' },
  fn('shop/cart.py', 'Cart.total'),
  fn('shop/cart.py', 'Cart.add'),
  fn('shop/orders.py', 'Order.subtotal'),
  fn('shop/orders.py', 'apply_subtotal'),
  fn('shop/report.py', 'Formatter.money'),
  fn('shop/report.py', 'totalize'),
  fn('main.py', 'total'),
  fn('lib/parseHTTPHeader.ts', 'parseHTTPHeader'),
  { ...fn('node_modules/x.js', 'totalExternal'), external: true },
];

const names = (query: string, limit?: number): string[] =>
  searchNodes(nodes, query, limit).map((h) => h.node.name);

describe('shared/search', () => {
  it('ranks exact names, then prefixes, then word starts, then substrings', () => {
    assert.deepEqual(names('total'), [
      // exact (the name, or a method's own name), shorter first
      'total',
      'Cart.total',
      // starts with it
      'totalize',
      // a word starts with it
      // (subtotal: "total" is inside the word, not at its start → contains)
      'Order.subtotal',
      'apply_subtotal',
    ]);
  });

  it('finds words in snake_case, camelCase and dotted names', () => {
    assert.deepEqual(names('sub'), ['Order.subtotal', 'apply_subtotal']);
    assert.deepEqual(names('header'), ['parseHTTPHeader']);
    assert.deepEqual(words('parseHTTPHeader'), ['parse', 'http', 'header']);
    assert.deepEqual(words('Order.sub_total'), ['order', 'sub', 'total']);
  });

  it('matches the file path, then letters in order', () => {
    assert.deepEqual(names('report'), ['totalize', 'Formatter.money']);
    assert.deepEqual(names('fmtm'), ['Formatter.money']);
    assert.deepEqual(names('cart'), ['cart.py', 'Cart.add', 'Cart.total']);
  });

  it('ignores case, blanks and external code; respects the limit', () => {
    assert.deepEqual(names('  CART.ADD '), ['Cart.add']);
    assert.deepEqual(names(''), []);
    assert.ok(!names('external').includes('totalExternal'));
    assert.equal(names('t', 2).length, 2);
  });
});
