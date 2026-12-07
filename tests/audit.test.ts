import { expect, it, vi } from 'vitest';
import { createParser, extractJson, JsonParseError } from '../src/index.js';
import { compileSchema, SchemaDefinitionError } from '../src/schema.js';
import type { JsonValue } from '../src/index.js';

const ticks = String.fromCharCode(0x60).repeat(3);

it('selects a CR-delimited JSON fence before an unfenced candidate', () => {
  // CommonMark recognizes CR, LF and CRLF as line endings (§2.1).
  // https://spec.commonmark.org/0.31.2/#characters-and-lines
  const fence = (payload: string) =>
    ['[prose]', ticks + 'json', payload, ticks, '[false]'].join('\r');
  expect(extractJson(fence('true'))).toBe(true);
  const repaired = extractJson(fence('{ok:True}'), { mode: 'repair' });
  expect(repaired.value).toEqual({ ok: true });
  expect(repaired.truncated).toBe(false);
  // Count source units from the start of each affected region, including CR.
  expect(
    repaired.diagnostics.map(({ kind, offset }) => [kind, offset]),
  ).toEqual([
    ['prose', 0],
    ['fence', 8],
    ['unquoted-key', 17],
    ['literal', 20],
    ['fence', 26],
    ['prose', 30],
  ]);
  expect(() => extractJson(fence('[1,]'))).toThrow(
    expect.objectContaining({ code: 'SYNTAX', line: 3, column: 4 }),
  );
});

it.each([']', '}', ','])(
  'does not commit a repaired top-level number before %j',
  (punctuation) => {
    // RFC 8259 §§2–3: these separators are structural only inside containers.
    // The first number has a whitespace boundary; the second has none.
    // https://www.rfc-editor.org/rfc/rfc8259.html#section-2
    const values: JsonValue[] = [];
    const parser = createParser({
      framing: 'concatenated',
      mode: 'repair',
      onEvent(event) {
        if (event.type === 'value') values.push(event.value);
      },
    });
    parser.write('1 2' + punctuation);
    expect(() => parser.end()).toThrow(JsonParseError);
    expect(values).toEqual([1]);
  },
);

it('separates numbers from adjacent repaired literals in concatenated framing', () => {
  // An uppercase letter cannot continue a complete JSON number (RFC 8259
  // §6), so the following exact recognized literals belong to new records.
  // https://www.rfc-editor.org/rfc/rfc8259.html#section-6
  const parser = createParser({ framing: 'concatenated', mode: 'repair' });
  parser.write('1Tr');
  parser.write('ue -2NaN');
  const { value, diagnostics } = parser.end();
  expect(value).toEqual([1, true, -2, null]);
  expect(diagnostics.map(({ kind, offset }) => [kind, offset])).toEqual([
    ['literal', 1],
    ['literal', 8],
  ]);

  const invalid = createParser({ framing: 'concatenated', mode: 'repair' });
  invalid.write('1Truely');
  expect(() => invalid.end()).toThrow(JsonParseError);
});

it('validates the URI authority and remainder as separate grammar components', () => {
  // RFC 3986 §§3, 3.2.2 and 3.3: authority ends at the first slash,
  // question mark or number sign. A path after authority is empty or starts
  // with a slash. Space is neither a pchar nor a query/fragment character.
  // https://www.rfc-editor.org/rfc/rfc3986.html#section-3
  const schema = compileSchema({ format: 'uri' });
  const authority = 'node'.repeat(256) + '.example';
  expect(schema.validate('scheme://' + authority + '/a?b#c').valid).toBe(true);
  expect(schema.validate('scheme://[2001:db8::1]/a').valid).toBe(true);
  expect(
    schema.validate('scheme://[ffff:ffff:ffff:ffff:ffff:ffff:192.192.192.192]/')
      .valid,
  ).toBe(true);
  expect(schema.validate('scheme:a//b').valid).toBe(true);
  expect(schema.validate('scheme://' + authority + '/a?b# ').valid).toBe(false);
  expect(schema.validate('scheme://' + authority + ':bad/a').valid).toBe(false);
  expect(schema.validate('scheme://[2001:db8:::1]/a').valid).toBe(false);
  // Reasoning: the authority and remainder should each be checked once on
  // their own text, without a regex retrying every possible split point.
  const scan = vi.spyOn(RegExp.prototype, 'exec');
  let inputs: unknown[];
  try {
    schema.validate('scheme://' + authority + '/a?b# ');
    inputs = scan.mock.calls.map(([input]) => input);
  } finally {
    scan.mockRestore();
  }
  expect(inputs.filter((input) => input === authority)).toHaveLength(1);
  expect(inputs.filter((input) => input === '/a?b# ')).toHaveLength(1);
});

it('reuses both successful and failed checks of recursive branches', () => {
  // Draft 2020-12 core §§8.2.3.1 and 10.2.1: either array branch may
  // match. The unconstrained leaf must be exactly the string ok by pattern.
  // https://json-schema.org/draft/2020-12/json-schema-core#section-10.2.1
  const schema = compileSchema({
    $defs: {
      node: {
        anyOf: [
          {
            type: 'array',
            allOf: [
              { items: { $ref: '#/$defs/node' } },
              { items: { $ref: '#/$defs/node' } },
            ],
          },
          { type: 'array', items: { $ref: '#/$defs/node' }, maxItems: 1 },
          { type: 'string', pattern: '^ok$' },
        ],
      },
    },
    items: { $ref: '#/$defs/node' },
  });
  const levels = 9;
  const source = (leaf: string) =>
    '['.repeat(levels) + JSON.stringify(leaf) + ']'.repeat(levels);
  for (const [leaf, valid] of [
    ['ok', true],
    ['wrong', false],
  ] as const) {
    const pattern = vi.spyOn(RegExp.prototype, 'test');
    let checks: number;
    try {
      const result = schema.validate(JSON.parse(source(leaf)) as JsonValue);
      expect(result.valid).toBe(valid);
      checks = pattern.mock.contexts.filter(
        (regexp: unknown) =>
          regexp instanceof RegExp && regexp.source === '^ok$',
      ).length;
    } finally {
      pattern.mockRestore();
    }
    // Both branches refer to the same rule on the same instance. There is
    // one leaf, so duplicating branches must not duplicate its pattern check.
    expect(checks).toBe(1);
  }

  const events: string[] = [];
  const parser = createParser({
    schema,
    onEvent(event) {
      events.push(event.type);
    },
  });
  parser.write(source('wrong'));
  expect(() => parser.end()).toThrow(
    expect.objectContaining({
      code: 'SCHEMA',
      issue: expect.objectContaining({
        path: '/0',
        keyword: 'anyOf',
      }) as unknown,
    }),
  );
  expect(events).toEqual(['doomed', 'error']);
});

it('compiles long chains of local references and rejects an unproductive cycle', () => {
  // Draft 2020-12 core §§8.2.3.1 and 9.4.1: a reference applies its
  // target to the same instance. Following finitely many references leads
  // to the integer schema, while the cyclic one never reaches a base case.
  // https://json-schema.org/draft/2020-12/json-schema-core#section-9.4.1
  const length = 12_000;
  const chain = (last: object) =>
    compileSchema({
      $ref: '#/$defs/0',
      $defs: Object.fromEntries(
        Array.from({ length }, (_, index) => [
          String(index),
          index + 1 === length
            ? last
            : { $ref: '#/$defs/' + String(index + 1) },
        ]),
      ),
    });
  const schema = chain({ type: 'integer' });
  expect(schema.validate(1).valid).toBe(true);
  expect(schema.validate(1.5).valid).toBe(false);
  expect(() => chain({ $ref: '#/$defs/0' })).toThrow(SchemaDefinitionError);
});

it('compares deep const and enum values by structure', () => {
  // Draft 2020-12 validation §§6.1.2–6.1.3 use the core §4.2.2
  // definition of equality, which compares corresponding array elements.
  // https://json-schema.org/draft/2020-12/json-schema-core#section-4.2.2
  function nest(leaf: JsonValue): JsonValue {
    let value = leaf;
    for (let i = 0; i < 16_000; i++) value = [value];
    return value;
  }
  const literal = nest({ ['__proto__']: true });
  const matching = nest({ ['__proto__']: true });
  const different = nest({ ['__proto__']: false });
  for (const source of [{ const: literal }, { enum: [literal, null] }]) {
    const schema = compileSchema(source);
    expect(schema.validate(matching).valid).toBe(true);
    expect(schema.validate(different).valid).toBe(false);
  }
  const cyclic: unknown[] = [];
  cyclic.push(cyclic);
  expect(() => compileSchema({ const: cyclic })).toThrow(SchemaDefinitionError);
});

it('keeps the correct pointer when a standalone instance is shared', () => {
  // The first property fails the const constraint, so not passes. The
  // second property fails the same constraint at its own location.
  // https://json-schema.org/draft/2020-12/json-schema-core#section-10.2.2.1
  const child = { $ref: '#/$defs/child' };
  const schema = compileSchema({
    $defs: { child: { properties: { '~n/': { const: 'ok' } } } },
    allOf: [
      { not: { properties: { a: child } } },
      { properties: { b: child } },
    ],
  });
  const shared = { '~n/': 'wrong' };
  expect(schema.validate({ a: shared, b: shared })).toMatchObject({
    valid: false,
    issue: { path: '/b/~0n~1', keyword: 'const' },
  });
});

it('reuses nested failures without slicing growing absolute pointers', () => {
  // Draft 2020-12 core §§8.2.3.1, 10.2.1.2 and 10.3.1: the array
  // branches check the same nested instance at two different indices.
  // They can both reach the same integer leaf, or both fail on a string.
  // https://json-schema.org/draft/2020-12/json-schema-core#section-10.3.1
  const child = { $ref: '#' };
  const schema = compileSchema({
    anyOf: [
      { type: 'integer' },
      { type: 'array', items: child },
      { type: 'array', prefixItems: [true, child] },
    ],
  });
  const depth = 128;
  function nest(leaf: JsonValue): JsonValue {
    let value = leaf;
    for (let i = 0; i < depth; i++) value = [value, value];
    return value;
  }
  expect(schema.validate(nest(7)).valid).toBe(true);

  const value = nest('wrong');
  const slice = vi.spyOn(String.prototype, 'slice');
  let slicedUnits = 0;
  try {
    const result = schema.validate(value);
    for (const receiver of slice.mock.contexts) {
      const pointer = String(receiver);
      if (pointer.startsWith('/0')) slicedUnits += pointer.length;
    }
    expect(result).toEqual({
      valid: false,
      issue: {
        path: '',
        keyword: 'anyOf',
        message: 'Value violates anyOf at <root>',
      },
    });
  } finally {
    slice.mockRestore();
  }
  // There are only two one-digit segments per level. Rebasing the failure at
  // each sibling should require at most linear pointer work in this graph.
  expect(slicedUnits).toBeLessThanOrEqual(4 * depth);
});

it('checks shared acyclic data once for non-finite numbers', () => {
  // RFC 8259 §6 excludes Infinity even when a subtree is reused. A shared
  // acyclic object has the same number values at each of its references.
  // https://www.rfc-editor.org/rfc/rfc8259.html#section-6
  function sharedTree(leaf: JsonValue): JsonValue {
    let data = leaf;
    for (let i = 0; i < 9; i++) data = { first: data, second: data };
    return data;
  }
  const schema = compileSchema(true);
  const entries = vi.spyOn(Object, 'entries');
  let count: number;
  try {
    expect(schema.validate(sharedTree(42)).valid).toBe(true);
    count = entries.mock.calls.length;
  } finally {
    entries.mockRestore();
  }
  expect(count).toBeLessThanOrEqual(10);
  expect(schema.validate(sharedTree(Infinity))).toMatchObject({
    valid: false,
    issue: { path: '/first'.repeat(9), keyword: 'number' },
  });
});
