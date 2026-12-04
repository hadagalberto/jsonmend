import { expect, it } from 'vitest';
import { extractJson, JsonParseError } from '../src/index.js';

const ticks = String.fromCharCode(96).repeat(3);

it.each([
  ['\ufeff {"ok":true} \r\n', '{"ok":true}'],
  ['"\\"{brackets} and [text]\\""\r\n', '"\\"{brackets} and [text]\\""'],
  [' \n 42.5 \r\n ', '42.5'],
  ['false', 'false'],
  ['null', 'null'],
  [
    'Here is the payload: {"s":"escaped \\"} ]","a":[null]} and more',
    '{"s":"escaped \\"} ]","a":[null]}',
  ],
  ['Result: [1,{"nested":[]}] End', '[1,{"nested":[]}]'],
  [
    'Prefix [prose]\r\n  ' +
      ticks +
      'JSON \r\n{"answer":[true]}\r\n  ' +
      ticks +
      '\r\nSuffix',
    '{"answer":[true]}',
  ],
  [ticks + '\n"scalar"\n' + ticks, '"scalar"'],
  [
    ticks + 'js\nExample\n' + ticks + '\n' + ticks + 'json\n123\n' + ticks,
    '123',
  ],
  [ticks + ticks + 'json\n{}\n' + ticks + ticks, '{}'],
  [
    '\ufeff' +
      ticks +
      'json\ntrue\n' +
      ticks +
      '\n' +
      ticks +
      'json\nfalse\n' +
      ticks,
    'true',
  ],
])('extracts a strict JSON payload from %j', (text, payload) => {
  expect(extractJson(text)).toEqual(JSON.parse(payload));
});

it.each([
  '',
  'No payload.',
  'Answer: [1,]',
  'Answer: {bad: 1}',
  'Answer: {"unfinished":[',
  '[unrelated] {"later": 1}',
  ticks + 'json\n{}',
  ticks + ticks + 'json\n{}\n' + ticks,
  ticks + 'json\n{}\n' + ticks + 'json',
  ticks + 'json\n{}\n[]\n' + ticks,
  ticks + 'json\n{} extra\n' + ticks,
  ticks + 'json\n' + ticks,
])(
  'rejects missing, malformed, or ambiguous selected payload in %j',
  (text) => {
    // JSON.parse rejects the malformed selected regions under RFC 8259 grammar.
    // Fence selection requires one closed block and never substitutes a later candidate.
    expect(() => extractJson(text)).toThrow(JsonParseError);
  },
);

it('applies source and grammar limits without falling back to a later payload', () => {
  expect(() => extractJson('prefix {} trailing', { maxTotalSize: 9 })).toThrow(
    expect.objectContaining({ code: 'MAX_TOTAL_SIZE', offset: 9 }),
  );
  expect(() => extractJson('😀\r\nprefix [[[]]] {}', { maxDepth: 2 })).toThrow(
    expect.objectContaining({
      code: 'MAX_DEPTH',
      offset: 13,
      line: 2,
      column: 10,
    }),
  );
  expect(() =>
    extractJson('prefix {"abc":"😀"}', { maxStringLength: 2 }),
  ).toThrow(expect.objectContaining({ code: 'MAX_STRING_LENGTH' }));
  expect(() => extractJson('prefix [123]', { maxNumberLength: 2 })).toThrow(
    expect.objectContaining({ code: 'MAX_NUMBER_LENGTH' }),
  );
  expect(
    extractJson('Answer: {"n":9007199254740993}', { numberMode: 'bigint' }),
  ).toEqual({
    n: 9007199254740993n,
  });
});

it('preserves own prototype-sensitive members in frozen extracted objects', () => {
  const payload =
    '{"__proto__":{"leaked":true},"constructor":{"prototype":{"leaked":true}}}';
  const value = extractJson('Answer: ' + payload);
  expect(value).toEqual(JSON.parse(payload));
  expect(Object.hasOwn(value as object, '__proto__')).toBe(true);
  expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
  expect(Object.isFrozen(value)).toBe(true);
  expect(Object.prototype).not.toHaveProperty('leaked');
});
