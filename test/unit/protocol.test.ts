import * as assert from 'node:assert/strict';
import { PROTOCOL_VERSION, isExtToWebview, isWebviewToExt } from '../../src/shared/protocol';

describe('shared/protocol guards', () => {
  it('accepts valid webview → extension messages', () => {
    assert.ok(isWebviewToExt({ type: 'ready', protocol: PROTOCOL_VERSION }));
    assert.ok(isWebviewToExt({ type: 'log', level: 'warn', msg: 'hi' }));
  });

  it('rejects malformed webview → extension messages', () => {
    for (const bad of [
      null,
      'ready',
      [],
      { type: 'ready' },
      { type: 'log', level: 'loud', msg: 'x' },
      { type: 'log', level: 'info' },
      { type: 'nope' },
    ]) {
      assert.equal(isWebviewToExt(bad), false, JSON.stringify(bad));
    }
  });

  it('checks extension → webview messages', () => {
    assert.ok(isExtToWebview({ type: 'init', protocol: 1, settings: {} }));
    assert.equal(isExtToWebview({ type: 'init', protocol: 1 }), false);
    assert.equal(isExtToWebview({ type: 'ready', protocol: 1 }), false);
  });
});
