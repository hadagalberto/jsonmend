import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { createParser, JsonParseError } from '../src/index.js';
import type { JsonValue, ParserEvent } from '../src/index.js';

const encoder = new TextEncoder();

it('commits NDJSON records at LF, CRLF, or successful EOF', () => {
  // NDJSON §§3.1–3.2: https://github.com/ndjson/ndjson-spec
  const values: JsonValue[] = [];
  const parser = createParser({
    framing: 'ndjson',
    onEvent(event) {
      if (event.type === 'value') values.push(event.value);
    },
  });
  parser.write('\ufeff\n {"key":"😀\\n"}\r');
  expect(values).toEqual([]);
  parser.write('\n\t \r\n42\nnull');
  expect(values).toEqual([{ key: '😀\n' }, 42]);
  const result = parser.end();
  expect(result).toEqual([{ key: '😀\n' }, 42, null]);
  expect(values).toEqual([{ key: '😀\n' }, 42, null]);
  expect(Object.isFrozen(result)).toBe(true);
  expect(parser.end()).toBe(result);
  expect(() => {
    parser.write('2');
  }).toThrow(TypeError);
  const empty = createParser({ framing: 'ndjson' });
  empty.write('\r\n \t');
  expect(empty.end()).toEqual([]);
});

it.each([
  ['true false\n', 5],
  ['[1,\n2]\n', 3],
  ['{\r\n}\n', 1],
  ['"a\nb"\n', 2],
  ['true\rfalse', 4],
  ['true\r', 4],
  ['true\r\r\n', 4],
  ['1.e2\n', 2],
])(
  'rejects a malformed NDJSON record %j before committing it',
  (source, offset) => {
    // NDJSON §3 uses one RFC 8259 JSON text per line with LF or CRLF.
    const events: ParserEvent[] = [];
    const parser = createParser({
      framing: 'ndjson',
      onEvent: (event) => events.push(event),
    });
    expect(() => {
      for (const byte of encoder.encode(source))
        parser.write(Uint8Array.of(byte));
      parser.end();
    }).toThrow(
      expect.objectContaining({
        code: 'SYNTAX',
        offset,
        line: 1,
        column: offset + 1,
      }),
    );
    expect(events.map(({ type }) => type)).toEqual(['error']);
  },
);

it('reports a bare CR at its position across text chunks and input kinds', () => {
  for (const suffix of ['x', Uint8Array.of(0xff)]) {
    const parser = createParser({ framing: 'ndjson' });
    parser.write('42\r');
    expect(() => {
      parser.write(suffix);
    }).toThrow(
      expect.objectContaining({
        code: 'SYNTAX',
        offset: 2,
        line: 1,
        column: 3,
      }),
    );
  }
});

it('keeps committed records and reports absolute coordinates for later errors', () => {
  const events: ParserEvent[] = [];
  const parser = createParser({
    framing: 'ndjson',
    onEvent: (event) => events.push(event),
  });
  // The first line occupies six UTF-16 units, including its CRLF and surrogate pair.
  expect(() => {
    parser.write(encoder.encode('"😀"\r\n[1,]\n{}\n'));
  }).toThrow(
    expect.objectContaining({ code: 'SYNTAX', offset: 9, line: 2, column: 4 }),
  );
  expect(events.map(({ type }) => type)).toEqual(['value', 'error']);
  expect(events[0]).toEqual({ type: 'value', value: '😀' });
  expect(() => parser.end()).toThrow(JsonParseError);
});

it('bounds input cumulatively across records, including bytes, and rejects a second BOM', () => {
  const parser = createParser({ framing: 'ndjson', maxTotalSize: 4 });
  expect(() => {
    parser.write('1\n2\n3\n');
  }).toThrow(
    expect.objectContaining({
      code: 'MAX_TOTAL_SIZE',
      offset: 4,
      line: 3,
      column: 1,
    }),
  );
  const crlf = createParser({ framing: 'ndjson', maxTotalSize: 2 });
  crlf.write('1\r');
  expect(() => {
    crlf.write(Uint8Array.of(0x0a));
  }).toThrow(
    expect.objectContaining({
      code: 'MAX_TOTAL_SIZE',
      offset: 2,
      line: 2,
      column: 1,
    }),
  );
  const bom = createParser({ framing: 'ndjson' });
  expect(() => {
    bom.write('\ufeff{}\n\ufeff{}');
  }).toThrow(expect.objectContaining({ code: 'SYNTAX', offset: 4 }));
  const bytes = createParser({ framing: 'concatenated' });
  bytes.write(Uint8Array.of(0x7b, 0x7d, 0xf0));
  expect(() => bytes.end()).toThrow(
    expect.objectContaining({ code: 'INVALID_UTF8', offset: 2 }),
  );
});

it('uses maximal numbers and permits adjacent unambiguous JSON texts', () => {
  // RFC 8259 §§3 and 6 recognize scalar roots and prohibit leading zeroes.
  // https://www.rfc-editor.org/rfc/rfc8259.html
  const values: JsonValue[] = [];
  const parser = createParser({
    framing: 'concatenated',
    numberMode: 'string',
    onEvent(event) {
      if (event.type === 'value') values.push(event.value);
    },
  });
  parser.write('{}[1]truefalse"x"null12');
  expect(values).toEqual([{}, ['1'], true, false, 'x', null]);
  parser.write('.3e+2-4\n5');
  expect(values).toEqual([{}, ['1'], true, false, 'x', null, '12.3e+2', '-4']);
  expect(parser.end()).toEqual([
    {},
    ['1'],
    true,
    false,
    'x',
    null,
    '12.3e+2',
    '-4',
    '5',
  ]);
});

it.each([
  '',
  ' \n',
  '01',
  '-01',
  '1.x',
  '1x',
  '1}',
  '1e-',
  'true[',
  '{} garbage',
  '[1{}]',
])('rejects invalid concatenated input %j', (source) => {
  const parser = createParser({ framing: 'concatenated' });
  expect(() => {
    parser.write(source);
    parser.end();
  }).toThrow(JsonParseError);
});

it('resets snapshot and patch roots per record and shares completed values', () => {
  for (const partial of ['snapshot', 'patch'] as const) {
    const events: ParserEvent[] = [];
    const parser = createParser({
      framing: 'ndjson',
      partial,
      onEvent: (event) => events.push(event),
    });
    parser.write('{"x/y":{"v":1}}\n[true]\n');
    const [first, second] = parser.end();
    const roots = events.filter(
      (event) => event.type === 'partial' && event.path === '',
    );
    expect(
      roots.map((event) => event.type === 'partial' && event.status),
    ).toEqual(['inProgress', 'complete', 'inProgress', 'complete']);
    if (partial === 'snapshot') {
      const snapshots = roots.flatMap((event) =>
        event.type === 'partial' && event.mode === 'snapshot'
          ? [event.snapshot]
          : [],
      );
      expect(snapshots).toEqual([
        { value: {}, completed: [], inProgress: [''] },
        {
          value: { 'x/y': { v: 1 } },
          completed: ['', '/x~1y', '/x~1y/v'],
          inProgress: [],
        },
        { value: [], completed: [], inProgress: [''] },
        { value: [true], completed: ['', '/0'], inProgress: [] },
      ]);
      expect(snapshots[1]?.value).toBe(first);
      expect(snapshots[3]?.value).toBe(second);
    } else {
      // RFC 6901 §3 and RFC 6902 §4.1 define these pointer and operation forms.
      // https://www.rfc-editor.org/rfc/rfc6901.html and https://www.rfc-editor.org/rfc/rfc6902.html
      expect(
        events.flatMap((event) =>
          event.type === 'partial' && event.mode === 'patch'
            ? event.operations
            : [],
        ),
      ).toEqual([
        { op: 'add', path: '', value: {} },
        { op: 'add', path: '/x~1y', value: {} },
        { op: 'add', path: '/x~1y/v', value: 1 },
        { op: 'add', path: '', value: [] },
        { op: 'add', path: '/0', value: true },
      ]);
    }
  }
});

// A tree walk of the independent JSON.parse result gives the grammar order:
// Containers surround their members, object names precede their values, and
// each scalar has one start and one completion.
function grammarEvents(value: JsonValue, path = ''): unknown[] {
  const children: unknown[] = [];
  if (value !== null && typeof value === 'object') {
    for (const [key, member] of Object.entries<JsonValue>(value)) {
      // RFC 6901 §3: https://www.rfc-editor.org/rfc/rfc6901.html
      const childPath =
        path + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1');
      if (!Array.isArray(value))
        children.push({ type: 'key', key, path: childPath });
      children.push(...grammarEvents(member, childPath));
    }
  }
  return [
    { type: 'partial', path, status: 'inProgress' },
    ...children,
    { type: 'partial', path, status: 'complete' },
  ];
}

it.each(['ndjson', 'concatenated'] as const)(
  'matches independent values and grammar events across %s chunkings',
  (framing) => {
    fc.assert(
      fc.property(
        fc.array(fc.json(), { minLength: 1, maxLength: 8 }),
        fc.array(fc.nat(64), { maxLength: 30 }),
        (records, cuts) => {
          const sources = ['{"é/😀~":true}', ...records];
          // A whitespace separator keeps adjacent digits from merging into a single number.
          const source = sources.reduce((stream, record) => {
            const separator =
              framing === 'ndjson'
                ? '\r\n\n'
                : /^[0-9]/.test(record)
                  ? ' '
                  : '';
            return stream + separator + record;
          });
          // JSON.parse independently checks each frame, including scalar roots.
          const expected = sources.map(
            (record) => JSON.parse(record) as JsonValue,
          );
          const expectedEvents = expected.flatMap((value) => [
            ...grammarEvents(value),
            { type: 'value', value },
          ]);
          const run = (chunks: Iterable<string | Uint8Array>) => {
            const events: ParserEvent[] = [];
            const parser = createParser({
              framing,
              partial: 'snapshot',
              onEvent: (event) => events.push(event),
            });
            for (const chunk of chunks) parser.write(chunk);
            expect(parser.end()).toEqual(expected);
            expect(
              events.map((event) =>
                event.type === 'partial'
                  ? { type: event.type, path: event.path, status: event.status }
                  : event,
              ),
            ).toEqual(expectedEvents);
          };
          function* partition(input: string | Uint8Array) {
            let start = 0;
            for (const size of cuts) {
              yield input.slice(start, start + size);
              start += size;
            }
            yield input.slice(start);
          }
          run([source]);
          run(partition(source));
          run(partition(encoder.encode(source)));
        },
      ),
      { numRuns: 100, seed: 0x4a534f4e },
    );
  },
);

it('counts bounded work across many small records', () => {
  for (const framing of ['ndjson', 'concatenated'] as const) {
    const unit = framing === 'ndjson' ? '{"k":42}\n' : '{"k":42}';
    for (const count of [100, 1000, 10_000]) {
      const parser = createParser({
        framing,
        partial: 'snapshot',
        onEvent() {},
      });
      for (let i = 0; i < count; i++)
        for (const char of unit) parser.write(char);
      expect(parser.end()).toHaveLength(count);
      expect(parser.operations).toBeLessThanOrEqual(16 * count * unit.length);
    }
  }
});
