import assert from 'node:assert/strict';
import fc from 'fast-check';
import { expect, it } from 'vitest';
import { createParser, JsonParseError } from '../src/index.js';
import type {
  ParserEvent,
  ParserOptions,
  PartialSnapshot,
  PatchOperation,
} from '../src/index.js';

const encoder = new TextEncoder();

function parse(input: string | Uint8Array, options?: ParserOptions) {
  const parser = createParser(options);
  parser.write(input);
  return parser.end();
}

// RFC 8259 §§2–8. JSON.parse independently supplies JavaScript values.
// https://datatracker.ietf.org/doc/html/rfc8259
it.each([
  'null',
  'true',
  'false',
  ' -0 ',
  '0e-1',
  '-12.34E+56',
  '8E2',
  '1e400',
  '""',
  '"\u{1f600}\u00e1\u{1d11e}"',
  '"\\u0000\\uD834\\uDD1E\\ud800\\uDFFF"',
  '"\\"\\\\\\/\\b\\f\\n\\r\\t"',
  ' \r\n\t{"a":[null,{"b":true},false],"c":{}} ',
])('agrees with JSON.parse on %j', (source) => {
  expect(parse(source)).toStrictEqual(JSON.parse(source));
  expect(parse(encoder.encode(source))).toStrictEqual(JSON.parse(source));
});

it.each([
  '',
  ' \r\n',
  '"',
  '"x\\',
  '"\\u12',
  '"\\g"',
  '"\\u12G4"',
  '"a\nb"',
  'n',
  'nulX',
  'TrUE',
  '-',
  '00',
  '1.',
  '1e',
  '1E-',
  '1e+X',
  '+1',
  '[] []',
  'trueX',
  '1X',
  '[1,]',
  '{"x":1,}',
  '{"x" 1}',
  '{"x":}',
  '[1 2]',
  '{"x": 1 "y": 2}',
  '{x:1}',
  '[',
  '{',
  'fals',
  '[1}',
  '{"x"]',
  '\u00a01',
])('rejects %j', (source) => {
  expect(() => {
    JSON.parse(source);
  }).toThrow(SyntaxError);
  expect(() => parse(source)).toThrow(JsonParseError);
});

it('creates own members and overwrites duplicate names like JSON.parse', () => {
  const source =
    '{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"toString":1,"x":1,"\\u0078":2}';
  const value = parse(source);
  assert.deepStrictEqual(value, JSON.parse(source));
  expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
  expect(Object.getOwnPropertyDescriptor(value, '__proto__')).toMatchObject({
    value: { polluted: true },
    enumerable: true,
  });
  expect(Object.prototype).not.toHaveProperty('polluted');
});

it('supports exact token spellings and integer BigInt conversion', () => {
  const source =
    '[-0,9007199254740993,1.2300,4E-400,9e999,-123456789012345678901]';
  // The source tokens give the exact spellings and integer magnitudes.
  expect(parse(source, { numberMode: 'string' })).toEqual([
    '-0',
    '9007199254740993',
    '1.2300',
    '4E-400',
    '9e999',
    '-123456789012345678901',
  ]);
  expect(parse(source, { numberMode: 'bigint' })).toEqual([
    0n,
    9007199254740993n,
    '1.2300',
    '4E-400',
    '9e999',
    -123456789012345678901n,
  ]);
  expect(() => parse('01', { numberMode: 'bigint' })).toThrow(JsonParseError);
});

it('decodes every split of boundary UTF-8 sequences', () => {
  // https://datatracker.ietf.org/doc/html/rfc3629#section-4
  const source =
    '"\u007f\u0080\u07ff\u0800\ud7ff\ue000\uffff\u{10000}\u{10ffff}"';
  const bytes = encoder.encode(source);
  for (let i = 0; i <= bytes.length; i++) {
    const parser = createParser();
    parser.write(bytes.subarray(0, i));
    parser.write(bytes.subarray(i));
    expect(parser.end()).toBe(JSON.parse(source));
  }
});

it.each([
  [[0x80]],
  [[0xc0, 0xaf]],
  [[0xc1, 0xbf]],
  [[0xc2, 0x22]],
  [[0xe0, 0x9f, 0xbf]],
  [[0xed, 0xa0, 0x80]],
  [[0xf0, 0x8f, 0xbf, 0xbf]],
  [[0xf4, 0x90, 0x80, 0x80]],
  [[0xf5, 0x80, 0x80, 0x80]],
  [[0xff]],
  [[0xe2, 0x82]],
])('rejects malformed UTF-8 at the lead byte (%j)', (bytes) => {
  // RFC 3629 §4 prohibits surrogates and overlong encodings. The ASCII
  // prefix [" occupies two source units before the rejected sequence.
  const parser = createParser();
  parser.write(Uint8Array.of(0x5b, 0x22));
  expect(() => {
    for (const byte of bytes) parser.write(Uint8Array.of(byte));
    parser.end();
  }).toThrow(
    expect.objectContaining({
      code: 'INVALID_UTF8',
      offset: 2,
      line: 1,
      column: 3,
    }),
  );
});

it('mixes text and bytes at character boundaries', () => {
  const parser = createParser();
  parser.write('["');
  parser.write(Uint8Array.of(0xf0));
  parser.write('');
  parser.write(Uint8Array.of(0x9f, 0x98, 0x80));
  parser.write('",true]');
  expect(parser.end()).toEqual(['\u{1f600}', true]);
  const broken = createParser();
  broken.write(Uint8Array.of(0x22, 0xc2));
  expect(() => {
    broken.write('x"');
  }).toThrow(expect.objectContaining({ code: 'INVALID_UTF8', offset: 1 }));
});

it('counts CRLF once and astral characters as two source units', () => {
  const source = '\r\n[\n  "\u{1f600}",,]';
  // Four units precede line 3. Its invalid second comma is at column 8.
  for (const data of [source, encoder.encode(source)]) {
    const parser = createParser();
    expect(() => {
      for (let i = 0; i < data.length; i++) parser.write(data.slice(i, i + 1));
      parser.end();
    }).toThrow(
      expect.objectContaining({
        code: 'SYNTAX',
        offset: 11,
        line: 3,
        column: 8,
      }),
    );
  }
  expect(() => parse('[\r')).toThrow(
    expect.objectContaining({ offset: 2, line: 2, column: 1 }),
  );
});

it('ignores one leading BOM per RFC 8259 §8.1 and counts it in positions', () => {
  expect(parse(encoder.encode('\ufeff{}'))).toEqual({});
  expect(parse('\ufeff0')).toBe(0);
  expect(() => parse('\ufeff\ufeff0')).toThrow(
    expect.objectContaining({ offset: 1 }),
  );
  expect(() => parse(' \ufeff0')).toThrow(
    expect.objectContaining({ offset: 1 }),
  );
});

// RFC 8259 §9 permits limits. These inputs cross one resource limit at a time.
it('bounds depth before allocating the next container', () => {
  expect(parse('[[0]]', { maxDepth: 2 })).toEqual([[0]]);
  expect(() => parse('[[[0]]]', { maxDepth: 2 })).toThrow(
    expect.objectContaining({ code: 'MAX_DEPTH', offset: 2 }),
  );
  expect(parse('0', { maxDepth: 0 })).toBe(0);
  expect(() => parse('{}', { maxDepth: 0 })).toThrow(
    expect.objectContaining({ code: 'MAX_DEPTH', offset: 0 }),
  );
});

it('bounds decoded UTF-16 units of keys and values across writes', () => {
  expect(
    parse('{"\u{1f600}":"\\u0061\\u0062"}', { maxStringLength: 2 }),
  ).toEqual({ '\u{1f600}': 'ab' });
  expect(parse('[""]', { maxStringLength: 0 })).toEqual(['']);
  const parser = createParser({ maxStringLength: 1 });
  parser.write('{"a');
  expect(() => {
    parser.write('\\u0062":0}');
  }).toThrow(expect.objectContaining({ code: 'MAX_STRING_LENGTH', offset: 8 }));
  expect(() =>
    parse(encoder.encode('"\u{1f600}"'), { maxStringLength: 1 }),
  ).toThrow(expect.objectContaining({ code: 'MAX_STRING_LENGTH', offset: 2 }));
});

it('bounds number length, including punctuation', () => {
  const parser = createParser({ maxNumberLength: 4 });
  parser.write('[-1e');
  parser.write('+');
  expect(() => {
    parser.write('1]');
  }).toThrow(expect.objectContaining({ code: 'MAX_NUMBER_LENGTH', offset: 5 }));
  expect(parse('-1e0', { maxNumberLength: 4 })).toBe(-1);
  expect(() => parse('0', { maxNumberLength: 0 })).toThrow(
    expect.objectContaining({ code: 'MAX_NUMBER_LENGTH' }),
  );
});

it('bounds cumulative bytes and string units before processing the next unit', () => {
  expect(parse('"\u{1f600}"', { maxTotalSize: 4 })).toBe('\u{1f600}');
  expect(parse(encoder.encode('"\u{1f600}"'), { maxTotalSize: 6 })).toBe(
    '\u{1f600}',
  );
  const parser = createParser({ maxTotalSize: 4 });
  parser.write('"');
  expect(() => {
    parser.write(encoder.encode('\u{1f600}"'));
  }).toThrow(expect.objectContaining({ code: 'MAX_TOTAL_SIZE', offset: 1 }));
  expect(() => parse('   ', { maxTotalSize: 2 })).toThrow(
    expect.objectContaining({ code: 'MAX_TOTAL_SIZE', offset: 2 }),
  );
});

it.each([-1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1])(
  'rejects invalid limits (%s)',
  (maxDepth) => {
    expect(() => createParser({ maxDepth })).toThrow(RangeError);
  },
);

it('reports the first parse error once and permanently fails the parser', () => {
  const events: ParserEvent[] = [];
  const parser = createParser({ onEvent: (event) => events.push(event) });
  expect(() => {
    parser.write(']');
  }).toThrow(JsonParseError);
  expect(events).toHaveLength(1);
  const first = events[0];
  if (first?.type !== 'error') throw new Error('Expected an error event');
  expect(first.error).toBeInstanceOf(JsonParseError);
  expect(() => {
    parser.write('[]');
  }).toThrow(first.error);
  expect(() => parser.end()).toThrow(first.error);
  expect(events).toHaveLength(1);
});

it('emits the top-level value once after successful end', () => {
  const events: ParserEvent[] = [];
  const parser = createParser({ onEvent: (event) => events.push(event) });
  parser.write('true');
  expect(events).toEqual([]);
  expect(parser.end()).toBe(true);
  expect(events).toEqual([{ type: 'value', value: true }]);
  expect(parser.end()).toBe(true);
  expect(() => {
    parser.write(' ');
  }).toThrow(TypeError);
});

it('retains frozen snapshots and shares a completed subtree', () => {
  const views: PartialSnapshot[] = [];
  const locations: string[] = [];
  const parser = createParser({
    partial: 'snapshot',
    onEvent(event) {
      if (event.type === 'partial' && event.mode === 'snapshot') {
        views.push(event.snapshot);
        locations.push(event.path);
      }
    },
  });
  parser.write('{"done":[1],"open":{"str":"unfin');
  const before = views.at(-1);
  expect(locations.at(-1)).toBe('/open/str');
  expect(before?.value).toEqual({ done: [1], open: {} });
  expect(before?.completed).toEqual(['/done', '/done/0']);
  expect(before?.inProgress).toEqual(['', '/open', '/open/str']);
  parser.write('ished","ok":true}}');
  expect(parser.end()).toEqual({
    done: [1],
    open: { str: 'unfinished', ok: true },
  });
  const after = views.at(-1);
  expect(after?.completed).toEqual([
    '',
    '/done',
    '/done/0',
    '/open',
    '/open/str',
    '/open/ok',
  ]);
  expect(after?.inProgress).toEqual([]);
  expect(before?.value).toEqual({ done: [1], open: {} });
  expect(before?.inProgress).toEqual(['', '/open', '/open/str']);
  expect(Object.isFrozen(before?.value)).toBe(true);
  const firstValue = before?.value as { done: readonly number[] };
  const lastValue = after?.value as { done: readonly number[] };
  expect(firstValue.done === lastValue.done).toBe(true);
  expect(() =>
    Object.defineProperty(firstValue.done, '0', { value: 9 }),
  ).toThrow(TypeError);
});

it('emits the grammar milestones and pointer changes for every split', () => {
  // RFC 6901 §3 escapes ~ and /. RFC 6902 §4 defines add and replace.
  // https://datatracker.ietf.org/doc/html/rfc6901#section-3
  // https://datatracker.ietf.org/doc/html/rfc6902#section-4
  const source = '{"x/~":["\u{1f600}\\u0021"],"x/~":-1e-2}';
  const step = (path: string, status: string, changes: unknown[] = []) => ({
    type: 'partial',
    mode: 'patch',
    path,
    status,
    operations: changes,
  });
  const key = { type: 'key', key: 'x/~', path: '/x~1~0' };
  const expected = [
    step('', 'inProgress', [{ op: 'add', path: '', value: {} }]),
    key,
    step('/x~1~0', 'inProgress', [{ op: 'add', path: '/x~1~0', value: [] }]),
    step('/x~1~0/0', 'inProgress'),
    step('/x~1~0/0', 'complete', [
      { op: 'add', path: '/x~1~0/0', value: '\u{1f600}!' },
    ]),
    step('/x~1~0', 'complete'),
    key,
    step('/x~1~0', 'inProgress'),
    step('/x~1~0', 'complete', [
      { op: 'replace', path: '/x~1~0', value: -0.01 },
    ]),
    step('', 'complete'),
    { type: 'value', value: { 'x/~': -0.01 } },
  ];
  fc.assert(
    fc.property(fc.array(fc.nat(128)), (cuts) => {
      for (const data of [source, encoder.encode(source)]) {
        const events: ParserEvent[] = [];
        const parser = createParser({
          partial: 'patch',
          onEvent: (event) => events.push(event),
        });
        writePartitions(parser, data, cuts);
        parser.end();
        expect(events).toEqual(expected);
      }
    }),
    { numRuns: 100, seed: 0x4a534f4e },
  );
});

function writePartitions(
  parser: ReturnType<typeof createParser>,
  input: string | Uint8Array,
  cuts: number[],
) {
  let previous = 0;
  const points = cuts
    .map((cut) => cut % (input.length + 1))
    .sort((a, b) => a - b);
  for (const point of [...points, input.length]) {
    parser.write(input.slice(previous, point));
    previous = point;
  }
}

it('matches JSON.parse on valid JSON at arbitrary text and byte partitions', () => {
  fc.assert(
    fc.property(
      fc.json(),
      fc.array(fc.nat(256), { maxLength: 30 }),
      (source, cuts) => {
        const expected: unknown = JSON.parse(source);
        for (const data of [source, encoder.encode(source)]) {
          const parser = createParser();
          writePartitions(parser, data, cuts);
          expect(parser.end()).toStrictEqual(expected);
        }
      },
    ),
    { numRuns: 300, seed: 0x4a534f4e },
  );
});

it('only reports parse errors on arbitrary raw bytes', () => {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  fc.assert(
    fc.property(fc.uint8Array({ maxLength: 128 }), (data) => {
      let expected: unknown;
      try {
        expected = JSON.parse(decoder.decode(data));
      } catch {
        expect(() => parse(data)).toThrow(JsonParseError);
        return;
      }
      expect(parse(data)).toStrictEqual(expected);
    }),
    { numRuns: 500, seed: 0x4a534f4e },
  );
});

it('counts bounded work for long tokens, wide arrays and deep nesting', () => {
  for (const size of [64, 256, 1024, 4096]) {
    for (const source of [
      '"' + 'a'.repeat(size) + '"',
      '"' + '\u{1f600}'.repeat(size) + '"',
      '[' + '0,'.repeat(size) + '0]',
      '['.repeat(size) + '0' + ']'.repeat(size),
    ]) {
      for (const partial of ['off', 'snapshot', 'patch'] as const) {
        for (const input of [source, encoder.encode(source)]) {
          const parser = createParser({
            maxDepth: size,
            partial,
            onEvent() {},
          });
          for (let i = 0; i < input.length; i++)
            parser.write(input.slice(i, i + 1));
          parser.end();
          // Input decoding, grammar steps (at most one reconsumption),
          // token copying, member insertion and event creation have linear bounds.
          expect(parser.operations).toBeGreaterThanOrEqual(input.length);
          expect(parser.operations).toBeLessThanOrEqual(16 * input.length);
        }
      }
    }
  }
});

it('renders retained history lazily and keeps prototype-sensitive members local', () => {
  const snapshots: PartialSnapshot[] = [];
  const parser = createParser({
    partial: 'snapshot',
    onEvent(event) {
      if (event.type === 'partial' && event.mode === 'snapshot')
        snapshots.push(event.snapshot);
    },
  });
  parser.write('{"__proto__":{"first":true},"__proto__":');
  const original = snapshots.at(-1);
  parser.write('"second');
  const pending = snapshots.at(-1);
  parser.write('","0":null}');
  parser.end();

  // A duplicate scalar takes effect when its closing quote is consumed.
  const before: unknown = JSON.parse('{"__proto__":{"first":true}}');
  assert.deepStrictEqual(original?.value, before);
  assert.deepStrictEqual(pending?.value, before);
  expect(pending?.inProgress).toEqual(['', '/__proto__']);
  expect(pending?.completed).toEqual(['/__proto__', '/__proto__/first']);
  expect(snapshots[0]?.value).toEqual({});
  expect(snapshots.at(-1)?.completed).toEqual(['', '/0', '/__proto__']);
  expect(Object.getPrototypeOf(original?.value)).toBe(Object.prototype);
  expect(Object.prototype).not.toHaveProperty('first');
});

it('guards against event reentrancy and latches an uncaught handler exception', () => {
  const reason = new Error('synthetic handler failure');
  const parser = createParser({
    partial: 'patch',
    onEvent() {
      expect(() => {
        parser.write('true');
      }).toThrow(TypeError);
      expect(() => parser.end()).toThrow(TypeError);
      throw reason;
    },
  });
  expect(() => {
    parser.write('[]');
  }).toThrow(reason);
  expect(() => parser.end()).toThrow(reason);
});

it('matches an independent tree event walk with one or arbitrarily many chunks', () => {
  function oracle(value: unknown, path: string): unknown[] {
    const partial = (status: string, operations: unknown[]) => ({
      type: 'partial',
      mode: 'patch',
      path,
      status,
      operations,
    });
    const add = (value: unknown) => [{ op: 'add', path, value }];
    if (value === null || typeof value !== 'object') {
      return [partial('inProgress', []), partial('complete', add(value))];
    }
    const array = Array.isArray(value);
    const children: unknown[] = [];
    // RFC 6901 defines segment escaping. RFC 8259 defines member/value order in
    // the source. fc.json uses JSON.stringify, whose traversal follows Object.entries.
    for (const [key, child] of Object.entries(
      value as Record<string, unknown>,
    )) {
      const location =
        path + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1');
      if (!array) children.push({ type: 'key', key, path: location });
      children.push(...oracle(child, location));
    }
    return [
      partial('inProgress', add(array ? [] : {})),
      ...children,
      partial('complete', []),
    ];
  }

  fc.assert(
    fc.property(
      fc.json(),
      fc.array(fc.nat(256), { maxLength: 30 }),
      (source, cuts) => {
        const expected: unknown = JSON.parse(source);
        const expectedEvents = [
          ...oracle(expected, ''),
          { type: 'value', value: expected },
        ];
        for (const input of [source, encoder.encode(source)]) {
          for (const partitions of [[], cuts]) {
            const events: ParserEvent[] = [];
            const parser = createParser({
              partial: 'patch',
              onEvent: (event) => events.push(event),
            });
            writePartitions(parser, input, partitions);
            expect(parser.end()).toEqual(expected);
            expect(events).toEqual(expectedEvents);
          }
        }
      },
    ),
    { numRuns: 150, seed: 0x4a534f4e },
  );
});

// RFC 6902 §4.1 (add) and §4.3 (replace) applied in order by an independent,
// mutating applier that inserts operation values by reference, as common
// JSON Patch libraries do. RFC 6901 §4 defines pointer evaluation.
// https://www.rfc-editor.org/rfc/rfc6902#section-4.1
// https://www.rfc-editor.org/rfc/rfc6901#section-4
function applyPatch(document: unknown, operation: PatchOperation): unknown {
  if (operation.path === '') return operation.value;
  const tokens = operation.path
    .slice(1)
    .split('/')
    .map((token) => token.replaceAll('~1', '/').replaceAll('~0', '~'));
  const last = tokens.pop() as string;
  let target = document as Record<string, unknown> | unknown[];
  for (const token of tokens)
    target = (target as Record<string, unknown>)[token] as typeof target;
  if (Array.isArray(target)) {
    const index = Number(last);
    if (operation.op === 'add') target.splice(index, 0, operation.value);
    else target[index] = operation.value;
  } else {
    if (operation.op === 'replace' && !Object.hasOwn(target, last))
      throw new Error('replace target does not exist');
    Object.defineProperty(target, last, {
      value: operation.value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return document;
}

it('emits patch operations that an RFC 6902 applier can replay into the final value', () => {
  // Duplicate members exercise replace. JSON.parse supplies the final value.
  const duplicate = fc
    .tuple(fc.json(), fc.json())
    .map(([first, second]) => '{"k":' + first + ',"k":' + second + '}');
  fc.assert(
    fc.property(
      fc.oneof(fc.json(), duplicate),
      fc.array(fc.nat(256), { maxLength: 20 }),
      (source, cuts) => {
        let document: unknown;
        const parser = createParser({
          partial: 'patch',
          onEvent(event) {
            if (event.type === 'partial' && event.mode === 'patch')
              for (const operation of event.operations)
                document = applyPatch(document, operation);
          },
        });
        writePartitions(parser, source, cuts);
        parser.end();
        expect(document).toStrictEqual(JSON.parse(source));
      },
    ),
    { numRuns: 200, seed: 0x4a534f4e },
  );
});
