import { readFileSync } from 'node:fs';
import fc from 'fast-check';
import { jsonrepair } from 'jsonrepair';
import { expect, expectTypeOf, it } from 'vitest';
import { createParser, extractJson, JsonParseError } from '../src/index.js';
import type {
  ParserEvent,
  RepairOptions,
  RepairParserEvent,
} from '../src/index.js';

function repair(source: string, options?: Omit<RepairOptions, 'mode'>) {
  const parser = createParser({ ...options, mode: 'repair' });
  parser.write(source);
  return parser.end();
}

const fence = '\x60\x60\x60';

// RFC 8259 sections 2–7 specify the valid spellings on the right.
// https://www.rfc-editor.org/rfc/rfc8259
const overlaps = [
  ['[1,]', '[1]'],
  ['{"x":1,}', '{"x":1}'],
  ['[1 2]', '[1,2]'],
  ['{a:1 b:2}', '{"a":1,"b":2}'],
  ['[1/* note */2]', '[1,2]'],
  ['[1// note\n,2]', '[1,2]'],
  ["['one',\u201ctwo\u201d,\u2018three\u2019]", '["one","two","three"]'],
  ['["a\nb\t"]', '["a\\nb\\t"]'],
  ['[True,False,None,undefined]', '[true,false,null,null]'],
  ['{"a":["one', '{"a":["one"]}'],
  ['[1,', '[1]'],
  [fence + 'json\n[1', '[1]'],
  [' ' + fence + 'json\n{x:1}\n' + fence, '{"x":1}'],
  ['[1,/* note */]', '[1]'],
  ['[[', '[[]]'],
];

it.each(overlaps)('agrees with jsonrepair on %j', (source, expected) => {
  expect(repair(source).value).toEqual(JSON.parse(expected));
  expect(JSON.parse(jsonrepair(source))).toEqual(JSON.parse(expected));
});

// Each column is independently justified in docs/divergences.md. A null
// expectation denotes a syntax error rather than a JSON null result.
const divergences = [
  ['prose-prefix', 'Answer: {x: 1}', '{"x":1}', null],
  ['prose-suffix', '{} complete.', '{}', null],
  ['number-boundary', '[1"two"]', '[1,"two"]', '["1","two"]'],
  ['hash-comment', '[1 # comment\n,2]', '[1,2]', '[1,"# comment",2]'],
  ['raw-nul', '["a\nb\u0000"]', '["a\\nb\\u0000"]', null],
  ['unknown-escape', '["a\\q"]', '["a\\\\q"]', '["aq"]'],
  ['malformed-unicode', '["\\u12"]', '["\\\\u12"]', null],
  ['nonfinite', '[NaN,Infinity]', '[null,null]', '["NaN","Infinity"]'],
  ['dangling-escape', '["a\\', '["a\\\\"]', '["a"]'],
  ['missing-value', '{"a":', null, '{"a":null}'],
  ['incomplete-number', '1e', null, '1'],
  ['fused-literal', '[truefalse]', null, '["truefalse"]'],
  ['leading-zero', '[01]', null, '["01"]'],
  ['unfinished-comment', '[1/* tail', null, '[1]'],
  ['default-framing', '{}\n[]', null, '[{},[]]'],
  ['jsonp', 'callback({x:1})', null, '{"x":1}'],
  ['bare-value', '{greeting: hello}', null, '{"greeting":"hello"}'],
  ['string-operator', '["a" + "b"]', null, '["ab"]'],
  ['ellipsis', '[1, ...]', null, '[1]'],
  ['leading-comma', '[,1]', null, '[1]'],
  ['repeated-comma', '[1,,2]', null, '[[1],2]'],
  ['unquoted-punctuation-key', '{a-b:1}', null, '{"a-b":1}'],
  ['unquoted-unicode-key', '{\u03b1:1}', null, '{"\u03b1":1}'],
  ['unquoted-numeric-key', '{1:1}', null, '{"1":1}'],
  ['special-whitespace', '[1,\u00a02]', null, '[1,2]'],
  ['leading-dot', '.2', null, '0.2'],
  ['trailing-dot', '1.', null, '1'],
  ['signed-nonfinite', '[-Infinity]', null, '["-Infinity"]'],
  ['mismatched-close', '{"a":1]', null, '{"a":1}'],
  ['inline-fence', fence + 'json {"a":1} ' + fence, null, '{"a":1}'],
  ['mongo-wrapper', 'NumberLong("2")', null, '"2"'],
  ['escaped-document', '{\\"a\\": \\"b\\"}', null, '{"a":"b"}'],
  ['valid-document', '["["]', '["["]', '["",[""]]'],
  ['truncated-literal', '{"a":tru', null, '{"a":"tru"}'],
  ['truncated-key', '{"a":"b","c', null, '{"a":"b","c":null}'],
  ['truncated-string-boundary', '{"k":"]', '{"k":"]"}', '{"k":""}'],
  [
    'unescaped-quote',
    '{"text": "He said "hi" ok"}',
    null,
    '{"text":"He said \\"hi\\" ok"}',
  ],
  ['unescaped-apostrophe', "{'a': 'it's'}", null, '{"a":"it\\"s"}'],
  [
    'fence-with-prose',
    'Sure:\n' + fence + 'json\n{"a":1}\n' + fence + '\nDone.',
    '{"a":1}',
    '["Sure:",{"a":1},"","\\nDone."]',
  ],
] as const;

it.each(divergences)(
  'documents and verifies the %s divergence',
  (id, source, ours, theirs) => {
    const docs = readFileSync(
      new URL('../docs/divergences.md', import.meta.url),
      'utf8',
    );
    expect(docs).toContain('\x60' + id + '\x60');
    if (ours === null) expect(() => repair(source)).toThrow(JsonParseError);
    else expect(repair(source).value).toEqual(JSON.parse(ours));
    if (theirs === null)
      expect(() => JSON.parse(jsonrepair(source)) as unknown).toThrow();
    else expect(JSON.parse(jsonrepair(source))).toEqual(JSON.parse(theirs));
  },
);

it('documents differences that depend on explicit framing or literal options', () => {
  const docs = readFileSync(
    new URL('../docs/divergences.md', import.meta.url),
    'utf8',
  );
  expect(docs).toContain('\x60adjacent-records\x60');
  expect(docs).toContain('\x60literal-policy\x60');
  const parser = createParser({ mode: 'repair', framing: 'concatenated' });
  parser.write('{}[]');
  expect(parser.end().value).toEqual([{}, []]);
  expect(() => jsonrepair('{}[]')).toThrow();
  expect(JSON.parse(jsonrepair('True'))).toBe(true);
  expect(repair('True', { literalPolicy: 'string' }).value).toBe('True');
  expect(() => repair('True', { literalPolicy: 'reject' })).toThrow(
    JsonParseError,
  );
});

it('reports every edit at the original UTF-16 offset', () => {
  const prefix = '\u{1f642} Answer:\r\n';
  const open = ' ' + fence + 'JSON\r\n';
  const body = "{key: 'one\n\\q' # comment\r\n other: [True,],}\r\n";
  const close = ' ' + fence + '\r\n';
  const source = prefix + open + body + close + 'Done.';
  const events: RepairParserEvent[] = [];
  const result = repair(source, { onEvent: (event) => events.push(event) });
  expect(result).toMatchObject({
    value: { key: 'one\n\\q', other: [true] },
    truncated: false,
  });
  // Offsets denote the first discarded/replaced unit or the location before
  // an insertion. The emoji contributes two units to the prefix.
  const expected = [
    ['prose', 0],
    ['fence', prefix.length + 1],
    ['unquoted-key', source.indexOf('key')],
    ['quotes', source.indexOf("'one")],
    ['control-character', source.indexOf('\n\\q')],
    ['invalid-escape', source.indexOf('\\q')],
    ['comment', source.indexOf('#')],
    ['missing-comma', source.indexOf('other')],
    ['unquoted-key', source.indexOf('other')],
    ['literal', source.indexOf('True')],
    ['trailing-comma', source.indexOf(',]')],
    ['trailing-comma', source.indexOf(',}')],
    ['fence', source.lastIndexOf(fence)],
    ['prose', source.indexOf('Done')],
  ];
  expect(result.diagnostics.map(({ kind, offset }) => [kind, offset])).toEqual(
    expected,
  );
  expect(result.diagnostics.every(({ message }) => message.length > 0)).toBe(
    true,
  );
  expect(
    events.flatMap((event) =>
      event.type === 'diagnostic'
        ? [[event.diagnostic.kind, event.diagnostic.offset]]
        : [],
    ),
  ).toEqual(expected);
  expect(events.at(-1)).toEqual({
    type: 'value',
    value: { key: 'one\n\\q', other: [true] },
  });
  expect(Object.isFrozen(result)).toBe(true);
  expect(Object.isFrozen(result.diagnostics)).toBe(true);
  expect(result.diagnostics.every(Object.isFrozen)).toBe(true);
});

it('closes each open string and container at one original end position', () => {
  const source = 'Answer: {"a":["one';
  const result = extractJson(source, { mode: 'repair' });
  expect(result).toMatchObject({ value: { a: ['one'] }, truncated: true });
  expect(
    result.diagnostics
      .slice(1)
      .map(({ kind, offset, message }) => [kind, offset, message]),
  ).toEqual([
    ['truncated', source.length, 'Closed an unfinished string'],
    ['truncated', source.length, 'Closed an unfinished array'],
    ['truncated', source.length, 'Closed an unfinished object'],
  ]);
  expect(repair('{').value).toEqual({});
  expect(repair('[').value).toEqual([]);
  expect(repair('{a:1,').diagnostics.map(({ kind }) => kind)).toEqual([
    'unquoted-key',
    'trailing-comma',
    'truncated',
  ]);
  expect(repair(fence + '\n[1\n' + fence).diagnostics).toContainEqual(
    expect.objectContaining({ kind: 'truncated', offset: 7 }),
  );
  expect(repair(fence + 'json\n{}')).toMatchObject({
    value: {},
    truncated: true,
  });
});

it('keeps valid JSON unchanged and emits no diagnostics', () => {
  fc.assert(
    fc.property(fc.json(), (source) => {
      expect(repair(source)).toEqual({
        value: JSON.parse(source) as unknown,
        diagnostics: [],
        truncated: false,
      });
    }),
    { numRuns: 100, seed: 0x4a534f4e },
  );
  expect(repair('\ufeff"a{\\u0041}\\\\\\n"').value).toBe('a{A}\\\n');
  expect(repair('"// /* # [1,] True"').diagnostics).toEqual([]);
  expect(repair('"\\uD800"').value).toBe('\uD800');
  expect(Object.is(repair('-0').value, -0)).toBe(true);
});

it('applies the literal policy only to exact non-JSON value tokens', () => {
  const source = '[True,False,None,undefined,NaN,Infinity]';
  expect(repair(source).value).toEqual([true, false, null, null, null, null]);
  expect(repair(source, { literalPolicy: 'string' }).value).toEqual([
    'True',
    'False',
    'None',
    'undefined',
    'NaN',
    'Infinity',
  ]);
  expect(() => repair(source, { literalPolicy: 'reject' })).toThrow(
    /literal policy/i,
  );
  expect(
    repair('{True: true, None: "NaN"}', { literalPolicy: 'reject' }).value,
  ).toEqual({ True: true, None: 'NaN' });
  expect(() => repair('[Trueish]')).toThrow(JsonParseError);
});

it('handles quote-specific escapes and preserves non-delimiting quotes', () => {
  expect(
    repair(
      '[\'it\\\'s "fine"\',\u201csay "hi" and \\\u201d\u201d,\u2018three\u2019]',
    ).value,
  ).toEqual(['it\'s "fine"', 'say "hi" and \u201d', 'three']);
  expect(repair('"a\\\n"').value).toBe('a\\\n');
  expect(repair('["\u0001\b\f\r\n\t"]').value).toEqual(['\u0001\b\f\r\n\t']);
});

it('selects one eligible Markdown region and preserves source-relative errors', () => {
  const source =
    '[ignored opening]\r\n' +
    fence +
    '\x60txt\r\n' +
    fence +
    'json\r\n[99]\r\n' +
    fence +
    '\r\n' +
    fence +
    '\x60\r\n  ' +
    fence +
    '\x60JsOn\r\n[1,]}\r\n  ' +
    fence +
    '\x60\x60\r\n[2]\r\n';
  expect(() => repair(source)).toThrow(
    expect.objectContaining({
      offset: source.indexOf('}'),
      line: 8,
      column: 5,
    }),
  );
  expect(repair(source.replace('[1,]}', '[1,]')).value).toEqual([1]);
  expect(
    repair('/* first { */\n// [\n# }\n[1]').diagnostics.map(({ kind }) => kind),
  ).toEqual(['comment', 'comment', 'comment']);
  expect(() => repair('prefix [oops] then {}')).toThrow(JsonParseError);
});

it('supports concatenated and NDJSON framing with their own record boundaries', () => {
  const multi = createParser({ mode: 'repair', framing: 'concatenated' });
  multi.write(fence + 'json\n12-3{}[True] null\n' + fence);
  expect(multi.end()).toMatchObject({
    value: [12, -3, {}, [true], null],
    truncated: false,
  });
  const ndjson = createParser({ mode: 'repair', framing: 'ndjson' });
  ndjson.write('# note\r\n{a:1,}\r');
  ndjson.write('\n\n[None] # note\n["last');
  expect(ndjson.end()).toMatchObject({
    value: [{ a: 1 }, [null], ['last']],
    truncated: true,
  });
  const empty = createParser({ mode: 'repair', framing: 'ndjson' });
  expect(empty.end()).toMatchObject({
    value: [],
    diagnostics: [],
    truncated: false,
  });
  for (const source of [
    '[1\n]\n',
    '"a\nb"',
    '{} {}\n',
    '{}\r',
    '/* a\nb */ {}',
    fence + 'json\n{}\n' + fence,
  ]) {
    const parser = createParser({ mode: 'repair', framing: 'ndjson' });
    expect(() => {
      parser.write(source);
      parser.end();
    }).toThrow(JsonParseError);
  }
});

it('emits completed NDJSON records during write and only closes a partial record at EOF', () => {
  const events: RepairParserEvent[] = [];
  const parser = createParser({
    mode: 'repair',
    framing: 'ndjson',
    onEvent: (event) => events.push(event),
  });
  parser.write('{a:1}');
  expect(events).toEqual([]);
  parser.write('\r');
  expect(events).toEqual([]);
  parser.write('\n[True');
  expect(events.at(-1)).toEqual({ type: 'value', value: { a: 1 } });
  expect(parser.end()).toMatchObject({
    value: [{ a: 1 }, [true]],
    diagnostics: [
      { kind: 'unquoted-key', offset: 1 },
      { kind: 'literal', offset: 8 },
      { kind: 'truncated', offset: 12 },
    ],
    truncated: true,
  });
  const invalid = createParser({ mode: 'repair', framing: 'ndjson' });
  expect(() => {
    invalid.write('{}\r\n{a}\n');
  }).toThrow(
    expect.objectContaining({
      line: 2,
      column: 3,
      offset: 6,
    }),
  );
});

it.each([
  '',
  'answer only',
  '[,]',
  '[1,,2]',
  '{a}',
  '{a 1}',
  '{"a"',
  '[1e+]',
  '[1-2]',
  '[1e 2]',
  '[-Infinity]',
  '[1}',
  '{}]',
  '[1] [2]',
  'true garbage',
  fence + 'json\n{} {}\n' + fence,
])('rejects %j without inventing data', (source) => {
  expect(() => repair(source)).toThrow(JsonParseError);
});

it('keeps original numeric spellings and object member safety', () => {
  const result = repair(
    '{__proto__: {polluted: True}, constructor: 9007199254740993, total:1.2e+4}',
    { numberMode: 'bigint' },
  ).value;
  expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
  expect(Object.hasOwn(result as object, '__proto__')).toBe(true);
  expect(Object.hasOwn(Object.prototype, 'polluted')).toBe(false);
  expect(result).toEqual({
    ['__proto__']: { polluted: true },
    constructor: 9007199254740993n,
    total: '1.2e+4',
  });
  expect(repair('{a:1, a:2}', { numberMode: 'string' }).value).toEqual({
    a: '2',
  });
});

it('enforces limits on original source and decoded values, including repaired keys', () => {
  const vectors = [
    ['long prose [1]', { maxTotalSize: 4 }, 'MAX_TOTAL_SIZE', 4],
    ['[1] long prose', { maxTotalSize: 4 }, 'MAX_TOTAL_SIZE', 4],
    [fence + 'json\n[1]\n' + fence, { maxTotalSize: 12 }, 'MAX_TOTAL_SIZE', 12],
    ['Answer: [[', { maxDepth: 1 }, 'MAX_DEPTH', 9],
    ['{abc:1}', { maxStringLength: 2 }, 'MAX_STRING_LENGTH', 3],
    ["['a\n\\q']", { maxStringLength: 3 }, 'MAX_STRING_LENGTH', 5],
    [
      '[NaN]',
      { maxStringLength: 2, literalPolicy: 'string' },
      'MAX_STRING_LENGTH',
      3,
    ],
    ['[123,]', { maxNumberLength: 2 }, 'MAX_NUMBER_LENGTH', 3],
  ] as const;
  for (const [source, options, code, offset] of vectors) {
    expect(() => repair(source, options)).toThrow(
      expect.objectContaining({ code, offset }),
    );
  }
  const parser = createParser({ mode: 'repair', maxTotalSize: 3 });
  expect(() => {
    parser.write(new TextEncoder().encode("'é'"));
  }).toThrow(expect.objectContaining({ code: 'MAX_TOTAL_SIZE', offset: 2 }));
});

it('keeps UTF-8 validation and parser lifecycle in repair mode', () => {
  const bytes = new TextEncoder().encode("[/*\u{1f642}*/'é',]");
  const expected = {
    value: ['é'],
    truncated: false,
    diagnostics: [
      { kind: 'comment', offset: 1 },
      { kind: 'quotes', offset: 7 },
      { kind: 'trailing-comma', offset: 10 },
    ],
  };
  for (let split = 0; split <= bytes.length; split++) {
    const parser = createParser({ mode: 'repair' });
    parser.write(bytes.subarray(0, split));
    parser.write(bytes.subarray(split));
    const result = parser.end();
    expect(result).toMatchObject(expected);
    expect(parser.end()).toBe(result);
    expect(() => {
      parser.write('');
    }).toThrow(TypeError);
  }
  for (const input of [
    Uint8Array.of(0x5b, 0xc0, 0xaf),
    Uint8Array.of(0x22, 0xf0, 0x9f),
  ]) {
    const parser = createParser({ mode: 'repair' });
    expect(() => {
      parser.write(input);
      parser.end();
    }).toThrow(expect.objectContaining({ code: 'INVALID_UTF8', offset: 1 }));
    expect(() => parser.end()).toThrow(
      expect.objectContaining({ code: 'INVALID_UTF8' }),
    );
  }
});

it('remains chunk-independent and uses bounded parser operations', () => {
  const unit = '{key: [1 2, True,], comment: "//"}';
  for (const count of [1, 128, 2048]) {
    const source = '[' + Array<string>(count).fill(unit).join(',') + ']';
    const parser = createParser({ mode: 'repair' });
    for (const char of source) parser.write(char);
    const result = parser.end();
    expect(result.value).toEqual(
      Array<unknown>(count).fill({ key: [1, 2, true], comment: '//' }),
    );
    expect(result.diagnostics).toHaveLength(count * 5);
    expect(parser.operations).toBeLessThan(source.length * 20);
  }
});

it('retains strict key and patch semantics for repaired values', () => {
  const events: RepairParserEvent[] = [];
  const parser = createParser({
    mode: 'repair',
    partial: 'patch',
    onEvent: (event) => events.push(event),
  });
  parser.write("{'a/b~': [True,],");
  expect(events).toEqual([]);
  const result = parser.end();
  expect(result.value).toEqual({ 'a/b~': [true] });
  expect(events.find((event) => event.type === 'key')).toMatchObject({
    key: 'a/b~',
    path: '/a~1b~0',
  });
  expect(
    events.flatMap((event) =>
      event.type === 'partial' && event.mode === 'patch'
        ? event.operations
        : [],
    ),
  ).toEqual([
    { op: 'add', path: '', value: {} },
    { op: 'add', path: '/a~1b~0', value: [] },
    { op: 'add', path: '/a~1b~0/0', value: true },
  ]);
});

it('preserves repaired values under arbitrary UTF-8 chunking and rejects invalid bytes', () => {
  const encoder = new TextEncoder();
  fc.assert(
    fc.property(
      fc.string({ unit: 'grapheme' }),
      fc.integer({ min: 1, max: 16 }),
      (value, chunkSize) => {
        const prefix = '{note:' + JSON.stringify(value);
        const bytes = encoder.encode(prefix + ',}');
        const parser = createParser({ mode: 'repair' });
        for (let offset = 0; offset < bytes.length; offset += chunkSize) {
          parser.write(bytes.subarray(offset, offset + chunkSize));
        }
        expect(parser.end()).toMatchObject({
          value: { note: value },
          diagnostics: [
            { kind: 'unquoted-key', offset: 1 },
            { kind: 'trailing-comma', offset: prefix.length },
          ],
        });
        // RFC 3629 §4 excludes FF from every UTF-8 byte position.
        // https://www.rfc-editor.org/rfc/rfc3629#section-4
        const invalid = createParser({ mode: 'repair' });
        invalid.write(encoder.encode(prefix));
        expect(() => {
          invalid.write(Uint8Array.of(0xff));
        }).toThrow(
          expect.objectContaining({
            code: 'INVALID_UTF8',
            offset: prefix.length,
          }),
        );
      },
    ),
    { numRuns: 100, seed: 0x4a534f4e },
  );
});
it('keeps the strict event type compatible with exhaustive handlers', () => {
  expectTypeOf<Extract<ParserEvent, { type: 'diagnostic' }>>().toBeNever();
  expectTypeOf<ParserEvent>().toExtend<RepairParserEvent>();
  expectTypeOf<
    Extract<RepairParserEvent, { type: 'diagnostic' }>
  >().not.toBeNever();
});

it('reports prose in another language after an unfenced payload', () => {
  expect(repair('Resposta: [True]\r\nÓtimo.')).toMatchObject({
    value: [true],
    diagnostics: [
      { kind: 'prose', offset: 0 },
      { kind: 'literal', offset: 11 },
      { kind: 'prose', offset: 18 },
    ],
  });
});

// Independent truncation oracle. A prefix of valid JSON is scanned with the
// RFC 8259 grammar (§§2–7) to find where it was cut. docs/repair.md defines
// the expected result for each place: EOF closes an open string and the open
// containers in order and drops a trailing comma; a cut inside a literal, a
// key, an incomplete number, or before a member's value is rejected; a cut
// inside an escape keeps its backslash as text. The expected value is then
// JSON.parse of the prefix completed by those rules.
// https://www.rfc-editor.org/rfc/rfc8259
type Cut =
  | {
      readonly kind: 'closable';
      readonly text: string;
      readonly added: boolean;
    }
  | {
      readonly kind:
        | 'empty'
        | 'truncated-literal'
        | 'incomplete-number'
        | 'truncated-key'
        | 'missing-value';
    };

function classifyCut(prefix: string): Cut & { readonly inString: boolean } {
  const backslash = String.fromCharCode(92);
  const stack: ('[' | '{')[] = [];
  // Object member states: key, colon, value, after. Array: value, after.
  const states: string[] = [];
  let string: 'key' | 'value' | undefined;
  let escape = -1;
  let hex = 0;
  let literal = false;
  let number = '';
  let comma = -1;
  // Set from the closure below once a complete top-level value is read.
  const done = { root: false };
  const setAfter = () => {
    if (states.length) states[states.length - 1] = 'after';
    else done.root = true;
  };
  for (let index = 0; index < prefix.length; index++) {
    const char = prefix.charAt(index);
    if (string) {
      if (escape >= 0) {
        if (hex > 0) hex--;
        else if (char === 'u') hex = 4;
        if (hex === 0) escape = -1;
      } else if (char === backslash) escape = index;
      else if (char === '"') {
        if (string === 'key') states[states.length - 1] = 'colon';
        else setAfter();
        string = undefined;
      }
      continue;
    }
    if (number && !/[\d.eE+-]/.test(char)) {
      number = '';
      setAfter();
    }
    if (literal && !/[a-z]/.test(char)) literal = false;
    if (/[\d.eE+-]/.test(char) && (number || !literal)) {
      if (!number) comma = -1;
      number += char;
      continue;
    }
    if (literal) continue;
    if (char === '[' || char === '{') {
      stack.push(char);
      states.push(char === '[' ? 'value' : 'key');
      comma = -1;
    } else if (char === ']' || char === '}') {
      stack.pop();
      states.pop();
      setAfter();
    } else if (char === '"') {
      const state = states.at(-1);
      string = state === 'key' ? 'key' : 'value';
      comma = -1;
    } else if (char === ':') states[states.length - 1] = 'value';
    else if (char === ',') {
      comma = index;
      states[states.length - 1] = stack.at(-1) === '{' ? 'key' : 'value';
    } else if (/[a-z]/.test(char)) {
      literal = true;
      comma = -1;
      // A literal is complete once its spelling is; the grammar forbids more letters.
      const word = /^(?:true|false|null)/.exec(prefix.slice(index));
      if (word && index + word[0].length <= prefix.length) {
        index += word[0].length - 1;
        literal = false;
        setAfter();
      }
    }
  }
  const closers = stack
    .slice()
    .reverse()
    .map((open) => (open === '[' ? ']' : '}'))
    .join('');
  const inString = string !== undefined;
  if (literal) return { kind: 'truncated-literal', inString };
  if (string === 'key') return { kind: 'truncated-key', inString };
  if (number && !/\d$/.test(number))
    return { kind: 'incomplete-number', inString };
  const state = states.at(-1);
  if (
    !string &&
    !number &&
    (state === 'colon' || state === 'value') &&
    comma < 0 &&
    stack.at(-1) === '{'
  )
    return { kind: 'missing-value', inString };
  if (string === 'value') {
    // An unfinished escape keeps its backslash: double it to spell that text.
    const text =
      escape >= 0
        ? prefix.slice(0, escape) + backslash + prefix.slice(escape)
        : prefix;
    return {
      kind: 'closable',
      text: text + '"' + closers,
      added: true,
      inString,
    };
  }
  if (comma >= 0)
    return {
      kind: 'closable',
      text: prefix.slice(0, comma) + prefix.slice(comma + 1) + closers,
      added: true,
      inString,
    };
  if (!done.root && stack.length === 0 && !number)
    return { kind: 'empty', inString };
  return {
    kind: 'closable',
    text: prefix + closers,
    added: closers !== '',
    inString,
  };
}

// jsonrepair 3.15.0 rejects some complete, valid JSON texts, such as
// {"a":"x{"} and ["["]. A disagreement on a cut is attributed to that
// behavior when jsonrepair also disagrees with JSON.parse on the text that
// the documented rules complete.
function rejectsValid(text: string): boolean {
  try {
    return (
      JSON.stringify(JSON.parse(jsonrepair(text))) !==
      JSON.stringify(JSON.parse(text))
    );
  } catch {
    return true;
  }
}

// Divergence identifiers documented in docs/divergences.md for truncated
// prefixes of valid JSON, keyed by the independent cut class.
const truncationDivergences: Record<string, string> = {
  'valid-document': 'valid-document',
  'truncated-literal': 'truncated-literal',
  'incomplete-number': 'incomplete-number',
  'truncated-key': 'truncated-key',
  'missing-value': 'missing-value',
  string: 'truncated-string-boundary',
  'dangling-escape': 'dangling-escape',
};

it('repairs every truncated prefix of valid JSON as documented and lists each jsonrepair divergence', () => {
  const docs = readFileSync(
    new URL('../docs/divergences.md', import.meta.url),
    'utf8',
  );
  for (const id of Object.values(truncationDivergences))
    expect(docs).toContain('\x60' + id + '\x60');
  fc.assert(
    fc.property(
      fc.jsonValue({ maxDepth: 3 }),
      fc.constantFrom(undefined, 2),
      (value, indent) => {
        const source = JSON.stringify(value, null, indent);
        for (let end = 0; end <= source.length; end++) {
          const prefix = source.slice(0, end);
          const cut = classifyCut(prefix);
          let ours: unknown;
          if (cut.kind === 'closable') {
            const result = repair(prefix);
            ours = JSON.parse(cut.text);
            expect(result.value).toStrictEqual(ours);
            expect(result.truncated).toBe(cut.added);
          } else {
            expect(() => repair(prefix)).toThrow(JsonParseError);
          }
          let theirs: unknown;
          let rejected = false;
          try {
            theirs = JSON.parse(jsonrepair(prefix));
          } catch {
            rejected = true;
          }
          const agree =
            cut.kind === 'closable'
              ? !rejected && JSON.stringify(theirs) === JSON.stringify(ours)
              : rejected;
          if (!agree) {
            const key =
              cut.kind !== 'closable'
                ? cut.kind
                : rejectsValid(cut.text)
                  ? 'valid-document'
                  : cut.inString && /\\(?:u[\da-fA-F]{0,3})?$/.test(prefix)
                    ? 'dangling-escape'
                    : cut.inString
                      ? 'string'
                      : 'unclassified';
            expect([key, prefix]).toEqual([
              truncationDivergences[key] === undefined ? '' : key,
              prefix,
            ]);
          }
        }
      },
    ),
    { numRuns: 200, seed: 0x4a534f4e },
  );
  // Every prefix of every case runs through both repairers. That takes about
  // 2 s locally and over 6 s on the Windows CI runners with coverage, so the
  // default 5 s timeout is raised. The number of runs is unchanged.
}, 60_000);
