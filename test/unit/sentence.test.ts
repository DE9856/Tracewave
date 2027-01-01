import * as assert from 'node:assert/strict';
import { sentence, type SentenceInput } from '../../src/shared/sentence';

const base: SentenceInput = { mode: 'idle', paused: false, files: 4, functions: 12 };
const text = (s: Partial<SentenceInput>): string => {
  const { lead, rest } = sentence({ ...base, ...s });
  return `${lead} ${rest}`;
};

describe('sentence', () => {
  it('says what is on the map when nothing runs', () => {
    assert.equal(text({}), '12 functions in 4 files. Run or debug a file to see it move.');
    assert.match(text({ functions: 1, files: 1 }), /^1 function in 1 file\./);
  });

  it('names the running function, and its line when paused', () => {
    const step = { name: 'tax', file: 'shop/pricing.py', line: 17, calls: 3 };
    assert.equal(text({ mode: 'live', step }), 'tax is running in shop/pricing.py, called 3 times');
    assert.equal(
      text({ mode: 'debug', step: { ...step, calls: 1 } }),
      'tax is paused at line 18 of shop/pricing.py',
    );
  });

  it('says when counts are estimates', () => {
    const step = { name: 'tax', file: 'a.py', calls: 12 };
    assert.equal(
      text({ mode: 'live', step, estimated: true }),
      'tax is running in a.py, called about 12 times',
    );
  });

  it('reports the failure after a run, with its line', () => {
    const failure = {
      name: 'parse_line',
      file: 'shop/orders.py',
      line: 23,
      type: 'ValueError',
      message: 'bad',
    };
    const s = sentence({ ...base, failure });
    assert.equal(s.tone, 'error');
    assert.equal(`${s.lead} ${s.rest}`, 'ValueError in parse_line, line 24 of shop/orders.py: bad');
  });

  it('puts what the pointer is on first', () => {
    const focus = {
      kind: 'file' as const,
      name: 'a/b.py',
      file: 'a/b.py',
      calls: 2,
      errors: 0,
      functions: 5,
    };
    const step = { name: 'tax', file: 'x.py', calls: 1 };
    assert.equal(text({ mode: 'live', step, focus }), 'b.py in a, 5 functions, called twice');
  });

  it('warns about stuck code', () => {
    const stuck = { name: 'wait', file: 'a.py', line: 3, kind: 'stuck' as const, seconds: 7.9 };
    const s = sentence({ ...base, mode: 'live', stuck });
    assert.equal(s.tone, 'warn');
    assert.match(s.rest, /7 seconds, at line 4 of a\.py/);
  });
});
