import fc from 'fast-check';
import * as v from 'valibot';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { createParser } from '../src/index.js';
import type {
  JsonValue,
  ParserEvent,
  ParserFraming,
  RepairParserEvent,
} from '../src/index.js';
import {
  compileSchema,
  SchemaDefinitionError,
  SchemaValidationError,
  validateStandard,
} from '../src/schema.js';

// Configuration errors protect against accepting data using fewer constraints
// than the caller supplied. References can resolve only to compiled own nodes.
it.each([
  [null, '', 'schema'],
  [[], '', 'schema'],
  [{ $schema: 'https://json-schema.org/draft/2019-09/schema' }, '', '$schema'],
  [
    { properties: { 'a/b~': { minProperties: 1 } } },
    '/properties/a~1b~0',
    'minProperties',
  ],
  [{ anyOf: [true, { contains: true }] }, '/anyOf/1', 'contains'],
  [
    { $defs: { unused: { unevaluatedItems: false } } },
    '/$defs/unused',
    'unevaluatedItems',
  ],
  [{ $ref: 'https://example.invalid/s' }, '', '$ref'],
  [{ $ref: 'file:///synthetic.json' }, '', '$ref'],
  [{ $ref: '#anchor' }, '', '$ref'],
  [{ $ref: '#/%XX' }, '', '$ref'],
  [{ $ref: '#/%FF' }, '', '$ref'],
  [{ $ref: '#/$defs/a#b', $defs: { 'a#b': true } }, '', '$ref'],
  [{ $ref: '#/$defs/~2' }, '', '$ref'],
  [{ $ref: '#/$defs/constructor', $defs: {} }, '', '$ref'],
  [{ $ref: '#/const', const: {} }, '', '$ref'],
  [
    { $ref: '#/$defs/a', $defs: { a: { allOf: [{ $ref: '#' }] } } },
    '/$defs/a/allOf/0',
    '$ref',
  ],
  [{ type: [] }, '', 'type'],
  [{ type: ['null', 'null'] }, '', 'type'],
  [{ type: 'timestamp' }, '', 'type'],
  [{ required: ['x', 'x'] }, '', 'required'],
  [{ required: [false] }, '', 'required'],
  [{ properties: [] }, '', 'properties'],
  [{ $defs: false }, '', '$defs'],
  [{ enum: false }, '', 'enum'],
  [{ prefixItems: [] }, '', 'prefixItems'],
  [{ oneOf: true }, '', 'oneOf'],
  [{ minLength: -1 }, '', 'minLength'],
  [{ maxItems: 1.5 }, '', 'maxItems'],
  [{ minimum: '1' }, '', 'minimum'],
  [{ multipleOf: 0 }, '', 'multipleOf'],
  [{ pattern: '[' }, '', 'pattern'],
  [{ pattern: true }, '', 'pattern'],
  [{ format: 'hostname' }, '', 'format'],
])('rejects invalid or unsupported schema %j', (schema, path, keyword) => {
  expect(() => compileSchema(schema)).toThrow(SchemaDefinitionError);
  expect(() => compileSchema(schema)).toThrow(
    expect.objectContaining({ path, keyword }),
  );
});

it('uses only own keys and preserves special keys without prototype mutation', () => {
  // A required inherited property is absent. An own __proto__ property is ordinary JSON data.
  const schema = compileSchema({
    type: 'object',
    required: ['__proto__', 'constructor'],
    properties: {
      ['__proto__']: { type: 'integer' },
      constructor: { type: 'integer' },
    },
    additionalProperties: false,
  });
  expect(schema.validate({ ['__proto__']: 1 }).valid).toBe(false);
  const result = schema.validate(
    { ['__proto__']: '1', constructor: '2' },
    { coerce: true },
  );
  expect(result).toMatchObject({
    valid: true,
    value: { ['__proto__']: 1, constructor: 2 },
  });
  if (result.valid)
    expect(Object.getPrototypeOf(result.value)).toBe(Object.prototype);
  expect(
    compileSchema({ additionalProperties: false }).validate({ constructor: 1 })
      .valid,
  ).toBe(false);
});

it('rejects numbers outside the finite instance representation, even under an unconstrained member', () => {
  // RFC 8259 §6 excludes Infinity as a JSON number representation. JavaScript
  // can produce it on overflow, even within a syntactically correct document.
  const schema = compileSchema(true);
  expect(schema.validate({ 'list/': [Infinity] })).toMatchObject({
    valid: false,
    issue: { path: '/list~1/0', keyword: 'number' },
  });
  expect(schema.validate({ n: 1n })).toMatchObject({
    valid: false,
    issue: { path: '/n', keyword: 'number' },
  });
  const parser = createParser({ schema });
  parser.write('{"n":1e999}');
  expect(() => parser.end()).toThrow(SchemaValidationError);
});

it('snapshots schema data and resolves escaped own definitions only', () => {
  // https://www.rfc-editor.org/rfc/rfc6901#section-6
  // RFC 6901 decodes URI escapes first, then ~1 and ~0 within each token.
  const source = {
    $defs: { 'a/b~€': { const: { safe: true } } },
    $ref: '#/$defs/a~1b~0%E2%82%AC',
  };
  const schema = compileSchema(source);
  source.$defs['a/b~€'].const.safe = false;
  expect(schema.validate({ safe: true }).valid).toBe(true);
  expect(schema.validate({ safe: false }).valid).toBe(false);
});

it.each([
  [0.3, 0.1, true],
  [0.30000000000000004, 0.1, false],
  [1e-300, 1e300, false],
  [1e300, 1e-300, true],
  [-0.03, 0.01, true],
])('tests decimal divisibility of %s by %s', (value, divisor, valid) => {
  // https://json-schema.org/draft/2020-12/json-schema-validation#section-6.2.1
  // JSON Schema validation §6.2.1. Scale both decimal representations by the
  // same power of ten and check divisibility on integers.
  expect(compileSchema({ multipleOf: divisor }).validate(value).valid).toBe(
    valid,
  );
});

it.each([
  ['date', '1900-02-29', false],
  ['date', '2000-02-29', true],
  ['date', '2000-02-29\n', false],
  ['date-time', '2017-01-01T00:59:60+01:00', true],
  ['date-time', '2017-01-01T01:59:60+01:00', false],
  ['date-time', '2020-06-30T23:59:60Z', false],
  ['date-time', '2016-12-31T23:59:60+00:60', false],
  ['email', 'synthetic@[IPv6:2001:db8::192.0.2.1]', true],
  ['email', 'synthetic@[IPv6:2001:db8::192.0.2.999]', false],
  ['email', 'synthetic@-example.invalid', false],
  ['email', 'synthetic@example.invalid\n', false],
  ['uri', 'example://[vF.a:b]/a%20b?x/y?#f?', true],
  ['uri', 'example://[::1]:9/next', true],
  ['uri', 'example://[::1]x/next', false],
  ['uri', 'example://host:bad/next', false],
  ['uri', 'example://user@host@other/', false],
  ['uri', 'example:bad%2', false],
  ['uri', 'example:a#b#c', false],
  ['uuid', '00000000-0000-0000-0000-000000000000\n', false],
] as const)('asserts %s syntax for %j', (format, value, valid) => {
  // https://www.rfc-editor.org/rfc/rfc3339#section-5.6
  // https://www.rfc-editor.org/rfc/rfc5321#section-4.1.2
  // https://www.rfc-editor.org/rfc/rfc3986#appendix-A
  // https://www.rfc-editor.org/rfc/rfc9562#section-4
  // RFC 3339 §5.6–5.7, RFC 5321 §4.1.2, RFC 3986 Appendix A, RFC 9562 §4.
  expect(compileSchema({ format }).validate(value).valid).toBe(valid);
});

describe('streaming schema checks', () => {
  it.each([
    [{ type: 'number' }, '"', '', 'type'],
    [{ type: 'integer' }, '1.1 ', '', 'type'],
    [{ maxLength: 1 }, '"😃x', '', 'maxLength'],
    [{ anyOf: [{ enum: ['abc'] }, { const: 'abd' }] }, '"abx', '', 'anyOf'],
    [{ const: 'abc' }, '"ax', '', 'const'],
    [{ maxItems: 1 }, '[0, ', '', 'maxItems'],
    [{ items: { type: 'number' } }, '[0,"', '/1', 'type'],
    [{ prefixItems: [{ maxLength: 1 }], items: false }, '["a",', '', 'items'],
    [
      { additionalProperties: false },
      '{"extra"',
      '/extra',
      'additionalProperties',
    ],
    [{ required: ['id'] }, '{}', '', 'required'],
    [{ items: { required: ['id'] } }, '[{}', '/0', 'required'],
    [{ not: { const: true } }, 't', '', 'not'],
    [false, 't', '', 'false'],
  ])(
    'reports an irreversible prefix for %j',
    (source, prefix, path, keyword) => {
      // Each vector excludes every possible completion under the cited JSON Schema
      // keyword. A consumed array comma commits to an additional item.
      const events: ParserEvent[] = [];
      const parser = createParser({
        schema: compileSchema(source),
        onEvent(event) {
          events.push(event);
        },
      });
      parser.write(prefix);
      const doomed = events.filter(
        (event): event is Extract<ParserEvent, { type: 'doomed' }> =>
          event.type === 'doomed',
      );
      expect(doomed).toHaveLength(1);
      expect(doomed[0]?.issue).toMatchObject({ path, keyword });
    },
  );

  it('keeps duplicate keys, unfinished numbers and high surrogate pairs viable', () => {
    // 1.2 can become integer 12 with e1. A duplicate ancestor member replaces
    // its entire value. A surrogate pair counts as a single Unicode code point.
    const schema = compileSchema({
      properties: {
        x: { items: { required: ['id'] } },
        s: { maxLength: 1 },
        n: { type: 'integer' },
      },
      required: ['x', 's', 'n'],
    });
    const text = '{"x":[{}],"s":"\\ud83d\\ude00","n":1.2e1,"x":[{"id":true}]}';
    const events: ParserEvent[] = [];
    const parser = createParser({
      schema,
      onEvent(event) {
        events.push(event);
      },
    });
    for (const char of text.split('')) parser.write(char);
    expect(events.some(({ type }) => type === 'doomed')).toBe(false);
    expect(parser.end()).toEqual(JSON.parse(text));
  });

  it('validates each record and emits only committed valid values', () => {
    const events: ParserEvent[] = [];
    const parser = createParser({
      schema: compileSchema({ type: 'integer' }),
      framing: 'ndjson',
      onEvent(event) {
        events.push(event);
      },
    });
    expect(() => {
      parser.write('1\n"2"\n3\n');
    }).toThrow(SchemaValidationError);
    expect(events.map(({ type }) => type)).toEqual([
      'value',
      'doomed',
      'error',
    ]);
    expect(() => parser.end()).toThrow(SchemaValidationError);
  });

  it.each(['ndjson', 'concatenated'] as const)(
    'validates all valid %s records',
    (framing) => {
      // JSON numbers are valid integers regardless of record framing.
      const parser = createParser({
        schema: compileSchema({ type: 'integer' }),
        framing,
      });
      parser.write('1\n2');
      expect(parser.end()).toEqual([1, 2]);
    },
  );

  it('emits one doomed event per failed record before the error', () => {
    const events: ParserEvent[] = [];
    const parser = createParser({
      schema: compileSchema({ maxLength: 0 }),
      onEvent(e) {
        events.push(e);
      },
    });
    parser.write('"abc"');
    expect(() => parser.end()).toThrow('Value violates maxLength at <root>');
    expect(events.map(({ type }) => type)).toEqual(['doomed', 'error']);
  });

  it('keeps syntax errors distinct and validates without a listener', () => {
    const schema = compileSchema({ type: 'string' });
    const malformed = createParser({ schema });
    expect(() => {
      malformed.write('[' + '\\');
    }).toThrow(SyntaxError);
    const invalid = createParser({ schema });
    invalid.write('0');
    expect(() => invalid.end()).toThrow(SchemaValidationError);
  });

  it.each(['string', 'bigint'] as const)(
    'rejects schema with numberMode %s',
    (numberMode) => {
      expect(() =>
        createParser({ numberMode, schema: compileSchema(true) }),
      ).toThrow(TypeError);
    },
  );

  it('preserves viable prefixes while duplicate keys replace invalid nested values', () => {
    // A duplicate member replaces the entire earlier subtree. Check every
    // prefix while values constructed to violate the schema are still visible.
    fc.assert(
      fc.property(fc.integer({ min: 1 }), fc.string(), (count, text) => {
        const schema = compileSchema({
          items: {
            properties: { x: { type: 'integer', minimum: 1 } },
            required: ['x'],
          },
        });
        const parser = createParser({
          schema,
          onEvent(event) {
            expect(event.type).not.toBe('doomed');
          },
        });
        const json =
          '[{"x":' + JSON.stringify(text) + ',"x":' + String(count) + '}]';
        for (const unit of json) parser.write(unit);
        expect(parser.end()).toEqual([{ x: count }]);
      }),
      { numRuns: 100, seed: 0x4a534f4e },
    );
  });

  it('never reports doom for any prefix of generated valid documents', () => {
    const item = fc.oneof(
      fc.integer({ min: -50, max: 50 }),
      fc.string({ maxLength: 8 }),
      fc.boolean(),
    );
    const documents = fc.oneof(
      fc
        .jsonValue({ maxDepth: 3 })
        .map((value) => ({ value, schema: { const: value } })),
      fc.array(item, { maxLength: 5 }).map((value) => ({
        value,
        schema: {
          $defs: {
            item: {
              anyOf: [
                { type: 'integer', minimum: -50, maximum: 50 },
                { type: 'string', maxLength: 8 },
                { type: 'boolean' },
              ],
            },
          },
          type: 'array',
          maxItems: 5,
          items: { $ref: '#/$defs/item' },
        },
      })),
      fc
        .record({ slot: item, 'a/~': fc.array(item, { maxLength: 3 }) })
        .map((value) => ({
          value,
          schema: {
            allOf: [
              { required: ['slot', 'a/~'] },
              {
                additionalProperties: false,
                properties: {
                  slot: { const: value.slot },
                  'a/~': { const: value['a/~'] },
                },
              },
            ],
          },
        })),
      fc.constantFrom('', '😀', 'a😀', '\ud83d', '\ude00').map((value) => ({
        value,
        schema: { enum: [value, null], maxLength: Array.from(value).length },
      })),
    );
    // The generated data satisfies the schemas by construction. JSON.stringify
    // gives a known valid completion for every UTF-16 and UTF-8 prefix of it.
    fc.assert(
      fc.property(documents, ({ value, schema }) => {
        const text = JSON.stringify(value);
        const compiled = compileSchema(schema);
        for (const units of [
          text.split(''),
          Array.from(Buffer.from(text), (byte) => Uint8Array.of(byte)),
        ]) {
          const parser = createParser({
            schema: compiled,
            onEvent(event) {
              expect(event.type).not.toBe('doomed');
            },
          });
          for (const unit of units) parser.write(unit);
          expect(parser.end()).toEqual(JSON.parse(text));
        }
      }),
      { numRuns: 250, seed: 0x4a534f4e },
    );
  });
});

describe('schema-guided coercion', () => {
  it('normalizes decimal zero and rejects a long nonzero string that underflows', () => {
    // Zero is exactly representable regardless of fractional trailing zeros.
    // A strictly positive decimal fraction cannot be represented by zero.
    const schema = compileSchema({ type: 'number' });
    expect(schema.validate('0.000e20', { coerce: true })).toMatchObject({
      valid: true,
      value: 0,
    });
    const tiny = '0.' + '0'.repeat(10_000) + '1';
    expect(schema.validate(tiny, { coerce: true }).valid).toBe(false);
  });
  it('coerces explicit numeric types through objects, tuples, references and allOf', () => {
    const schema = compileSchema({
      $defs: { count: { allOf: [{ type: 'integer' }, { minimum: 2 }] } },
      properties: {
        'a/~': {
          prefixItems: [{ $ref: '#/$defs/count' }],
          items: { type: 'number' },
        },
      },
    });
    const input = { 'a/~': ['42', '2.5e1'] };
    expect(schema.validate(input).valid).toBe(false);
    const result = schema.validate(input, { coerce: true });
    expect(result).toEqual({
      valid: true,
      value: { 'a/~': [42, 25] },
      diagnostics: [
        { kind: 'coercion', path: '/a~1~0/0', from: '42', to: 42 },
        { kind: 'coercion', path: '/a~1~0/1', from: '2.5e1', to: 25 },
      ],
    });
    expect(input).toEqual({ 'a/~': ['42', '2.5e1'] });
  });

  it.each([
    ' 2 ',
    '02',
    '0x10',
    '2\n',
    '1e999',
    '1e-999',
    '9007199254740993',
    '2.5',
    '2.00000000000000001',
    '1',
  ])('rejects unsafe or invalid coercion of %j', (value) => {
    // RFC 8259 §6 grammar, exact decimal round-trip and minimum >= 2.
    expect(
      compileSchema({ type: 'integer', minimum: 2 }).validate(value, {
        coerce: true,
      }),
    ).toMatchObject({
      valid: false,
      issue: { path: '', keyword: value === '1' ? 'minimum' : 'type' },
    });
  });

  it('preserves accepted strings and avoids inferring a union branch or negation', () => {
    for (const source of [
      { type: ['string', 'number'] },
      { anyOf: [{ type: 'number' }, { const: '42' }] },
      { not: { type: 'number' } },
    ]) {
      expect(compileSchema(source).validate('42', { coerce: true })).toEqual({
        valid: true,
        value: '42',
        diagnostics: [],
      });
    }
  });

  it.each(['single', 'ndjson', 'concatenated'] satisfies ParserFraming[])(
    'emits committed coercions in %s mode',
    (framing) => {
      const schema = compileSchema({
        additionalProperties: { type: 'integer' },
      });
      const events: RepairParserEvent[] = [];
      const parser = createParser({
        mode: 'repair',
        framing,
        schema,
        coerce: true,
        onEvent(e) {
          events.push(e);
        },
      });
      parser.write('{n:"42"}');
      const result = parser.end();
      const value = { n: 42 };
      expect(result.value).toEqual(framing === 'single' ? value : [value]);
      expect(result.diagnostics.map(({ kind }) => kind)).toEqual([
        'unquoted-key',
        'coercion',
      ]);
      expect(events.map(({ type }) => type)).toEqual([
        'diagnostic',
        'key',
        'coercion',
        'value',
      ]);
    },
  );

  it('never emits speculative diagnostics for a rejected record', () => {
    const events: ParserEvent[] = [];
    const schema = compileSchema({
      properties: { n: { type: 'number' }, x: { const: 1 } },
    });
    const parser = createParser({
      schema,
      coerce: true,
      onEvent(e) {
        events.push(e);
      },
    });
    parser.write('{"n":"2","x":false}');
    expect(() => parser.end()).toThrow(SchemaValidationError);
    expect(events.map(({ type }) => type)).toEqual([
      'key',
      'key',
      'doomed',
      'error',
    ]);
  });
});

describe('Standard Schema v1', () => {
  // https://standardschema.dev/ specifies a success value (possibly transformed),
  // mapped issues, and a sync or async validate function.
  const zod = z.object({
    count: z
      .string()
      .regex(/^[0-9]+$/)
      .transform(Number),
  });
  const valibot = v.objectAsync({
    count: v.pipeAsync(
      v.number(),
      v.checkAsync(
        async (n) => Promise.resolve(n > 0),
        'Positive count required',
      ),
    ),
  });

  it('validates and infers the Zod output on a completed parser value', async () => {
    const parser = createParser();
    parser.write('{"count":"42"}');
    const result = await validateStandard(zod, parser.end());
    expect(result).toEqual({ value: { count: 42 } });
    if (!result.issues)
      expectTypeOf(result.value).toEqualTypeOf<{ count: number }>();
    const invalid = await validateStandard(zod, { count: 'no' });
    expect(invalid.issues).toEqual([
      expect.objectContaining({ path: ['count'] }),
    ]);
  });

  it('awaits real Valibot validation and preserves the issue path', async () => {
    expect(await validateStandard(valibot, { count: 1 })).toMatchObject({
      value: { count: 1 },
    });
    expect((await validateStandard(valibot, { count: 0 })).issues).toEqual([
      expect.objectContaining({
        message: 'Positive count required',
        path: [expect.objectContaining({ key: 'count' })],
      }),
    ]);
  });

  it('rejects unknown Standard Schema versions', async () => {
    const schema = {
      '~standard': {
        version: 2,
        vendor: 'synthetic',
        validate: () => ({ value: 1 }),
      },
    };
    await expect(
      Reflect.apply(validateStandard, undefined, [schema, null]),
    ).rejects.toThrow(TypeError);
  });
});

describe('streaming prefix work', () => {
  it.each([
    // JSON Schema 2020-12 validation §6.1.2–6.1.3 and core §10.2.1.3: no
    // string equals the number constants, and neither oneOf branch admits an array.
    // https://json-schema.org/draft/2020-12/json-schema-validation#section-6.1
    [{ const: 1 }, '"1"', 'const'],
    [{ enum: [1, 2] }, '"1"', 'enum'],
    [{ oneOf: [{ type: 'string' }, { type: 'null' }] }, '[]', 'oneOf'],
    [{ items: { oneOf: [{ type: 'string' }, { const: 1 }] } }, '[[]]', 'oneOf'],
  ])('rules out %j at the first token of %s', (definition, input, keyword) => {
    const issues: string[] = [];
    const parser = createParser({
      schema: compileSchema(definition),
      onEvent(event) {
        if (event.type === 'doomed') issues.push(event.issue.keyword);
      },
    });
    parser.write(input.slice(0, input.length === 4 ? 2 : 1));
    expect(issues).toEqual([keyword]);
  });

  it('stays linear in the input regardless of nesting depth', () => {
    // A recursive schema keeps constraints alive at every depth. Reasoning:
    // each input unit, started value, comma, and completed child should cost a
    // bounded number of rule evaluations determined by the schema, so the work
    // per input unit must not grow with the number of enclosing arrays.
    const schema = compileSchema({
      $defs: {
        node: {
          anyOf: [
            { type: 'array', items: { $ref: '#/$defs/node' } },
            { type: 'string', maxLength: 1_000_000 },
            { type: 'integer' },
          ],
        },
      },
      $ref: '#/$defs/node',
    });
    const leaves = [
      '"' + 'a'.repeat(4096) + '"',
      '[' + '1,'.repeat(2048) + '1]',
    ];
    for (const leaf of leaves) {
      // 511 enclosing arrays plus the array leaf reach the default maxDepth.
      const ratios = [1, 16, 128, 256, 511].map((depth) => {
        const input = '['.repeat(depth) + leaf + ']'.repeat(depth);
        let doomed = false;
        const parser = createParser({
          schema,
          onEvent(event) {
            if (event.type === 'doomed') doomed = true;
          },
        });
        for (let i = 0; i < input.length; i += 7)
          parser.write(input.slice(i, i + 7));
        parser.end();
        expect(doomed).toBe(false);
        return parser.operations / input.length;
      });
      for (const ratio of ratios) {
        expect(ratio).toBeLessThanOrEqual(64);
        expect(ratio).toBeLessThanOrEqual(2 * (ratios[0] ?? 0));
      }
    }
  });
});

describe('deep values', () => {
  // Validation, coercion and number checks keep their own stacks. Before they
  // did, each nesting level used call-stack frames and about 625 levels of a
  // recursive anyOf schema overflowed Node.js's default stack, so a document
  // within the default maxDepth of 512 could throw RangeError under coverage
  // or with a smaller stack. 100,000 levels needs far more than any default.
  const depth = 100_000;
  const leafPath = '/0'.repeat(depth);
  const recursive = {
    $defs: {
      node: {
        anyOf: [
          { type: 'array', items: { $ref: '#/$defs/node' } },
          { type: 'integer' },
        ],
      },
    },
    $ref: '#/$defs/node',
  };
  function nest(leaf: JsonValue, levels = depth): JsonValue {
    let value = leaf;
    for (let i = 0; i < levels; i++) value = [value];
    return value;
  }
  // Deep equality in the test runner recurses, so compare the shape here.
  function unwrap(value: JsonValue): [number, JsonValue] {
    let levels = 0;
    let current = value;
    while (Array.isArray(current) && current.length === 1) {
      current = (current as readonly JsonValue[])[0] as JsonValue;
      levels++;
    }
    return [levels, current];
  }

  // In draft 2020-12 core §§10.2.1.2–10.2.1.4, anyOf needs a matching
  // branch, oneOf needs exactly one, and not inverts the result. A leaf
  // that matches or fails determines which array branches match above it.
  // https://json-schema.org/draft/2020-12/json-schema-core#section-10.2.1
  it.each([
    { keyword: 'anyOf', source: recursive, invalidLeaf: 'x' },
    {
      keyword: 'oneOf',
      source: {
        oneOf: [{ type: 'integer' }, { type: 'array', items: { $ref: '#' } }],
      },
      invalidLeaf: 1.5,
    },
    {
      keyword: 'not',
      source: {
        not: { $ref: '#/$defs/n' },
        $defs: {
          n: {
            anyOf: [
              { type: 'string' },
              { type: 'array', items: { $ref: '#/$defs/n' } },
            ],
          },
        },
      },
      invalidLeaf: 's',
    },
  ])(
    'validates and rejects values nested 100,000 levels deep with $keyword',
    // This timeout guards against a hung run under coverage on shared CI runners.
    { timeout: 60_000 },
    ({ keyword, source, invalidLeaf }) => {
      const schema = compileSchema(source);
      const value = nest(1);
      const result = schema.validate(value);
      expect(result.valid).toBe(true);
      if (result.valid) expect(result.value).toBe(value);
      expect(schema.validate(nest(invalidLeaf))).toMatchObject({
        valid: false,
        issue: { path: '', keyword },
      });
    },
  );

  it('reports the deepest item and member issues at their exact locations', () => {
    const members = compileSchema({
      type: ['array', 'object'],
      items: { $ref: '#' },
      additionalProperties: false,
    });
    expect(members.validate(nest({ extra: true }))).toMatchObject({
      valid: false,
      issue: {
        path: leafPath + '/extra',
        keyword: 'additionalProperties',
      },
    });
    const items = compileSchema({
      $defs: {
        a: {
          type: 'array',
          prefixItems: [{ $ref: '#/$defs/a' }],
          items: false,
        },
      },
      $ref: '#/$defs/a',
    });
    expect(items.validate(nest([[], 5], depth - 1))).toMatchObject({
      valid: false,
      issue: {
        path: '/0'.repeat(depth - 1) + '/1',
        keyword: 'items',
      },
    });
  });

  it('coerces and checks numbers 100,000 levels deep', () => {
    const schema = compileSchema({
      type: ['array', 'integer'],
      items: { $ref: '#' },
    });
    const result = schema.validate(nest('7'), { coerce: true });
    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(unwrap(result.value)).toEqual([depth, 7]);
      expect(Object.isFrozen(result.value)).toBe(true);
      expect(result.diagnostics).toEqual([
        { kind: 'coercion', path: leafPath, from: '7', to: 7 },
      ]);
    }
    expect(schema.validate(nest(Number.NaN))).toMatchObject({
      valid: false,
      issue: { path: leafPath, keyword: 'number' },
    });
  });

  it.each(['off', 'snapshot'] as const)(
    'parses a value nested 20,000 levels deep with a schema and partial %s',
    (partial) => {
      const levels = 20_000;
      const parser = createParser({
        schema: compileSchema(recursive),
        maxDepth: levels,
        partial,
        ...(partial === 'off' ? {} : { onEvent: () => undefined }),
      });
      parser.write('['.repeat(levels) + '1' + ']'.repeat(levels));
      expect(unwrap(parser.end())).toEqual([levels, 1]);
      const coercing = createParser({
        schema: compileSchema({
          type: ['array', 'integer'],
          items: { $ref: '#' },
        }),
        coerce: true,
        maxDepth: levels,
      });
      coercing.write('['.repeat(levels) + '"1"' + ']'.repeat(levels));
      expect(unwrap(coercing.end())).toEqual([levels, 1]);
    },
  );
});

describe('prefix validity for generated schemas', () => {
  type Json =
    null | boolean | number | string | Json[] | { [key: string]: Json };
  const kinds = ['null', 'boolean', 'object', 'array', 'string', 'number'];
  const kindOf = (value: Json): string =>
    value === null
      ? 'null'
      : Array.isArray(value)
        ? 'array'
        : typeof value === 'number' && Number.isInteger(value)
          ? 'integer'
          : typeof value;

  // Builds a schema that the given value satisfies, by the keyword semantics
  // of draft 2020-12 (validation §§6.1–6.5, core §10.2). Every branch keeps at
  // least one path that accepts the value; the generated schema is also
  // asserted against the value before the streaming check runs.
  // https://json-schema.org/draft/2020-12/json-schema-validation
  function schemaFor(value: Json, pick: () => number, depth = 0): unknown {
    const type = kindOf(value);
    const others = kinds.filter(
      (other) => other !== type && !(type === 'integer' && other === 'number'),
    );
    const other = others[Math.floor(pick() * others.length)] ?? 'null';
    const nested = depth < 3;
    switch (Math.floor(pick() * 12)) {
      case 0:
        return true;
      case 1:
        return { type: pick() < 0.5 ? type : [type, other] };
      case 2:
        return { enum: [pick() < 0.5 ? 'zz' : 7, value] };
      case 3:
        return { const: value };
      case 4:
        return { not: { type: other } };
      case 5:
        return nested
          ? { anyOf: [{ type: other }, schemaFor(value, pick, depth + 1)] }
          : true;
      case 6:
        return nested
          ? { oneOf: [false, schemaFor(value, pick, depth + 1)] }
          : true;
      case 7:
        return nested
          ? {
              allOf: [
                schemaFor(value, pick, depth + 1),
                schemaFor(value, pick, depth + 1),
              ],
            }
          : true;
      case 8:
        return depth === 0
          ? {
              $defs: { d: schemaFor(value, pick, depth + 1) },
              $ref: '#/$defs/d',
            }
          : true;
    }
    if (typeof value === 'string') {
      const length = Array.from(value).length;
      return {
        type: 'string',
        maxLength: length + Math.floor(pick() * 2),
        minLength: Math.max(0, length - 1),
      };
    }
    if (typeof value === 'number')
      return {
        type,
        minimum: value - Math.floor(pick() * 3),
        maximum: value + Math.floor(pick() * 3),
      };
    if (Array.isArray(value)) {
      const schema: Record<string, unknown> = {
        type: 'array',
        maxItems: value.length + Math.floor(pick() * 2),
        minItems: Math.max(0, value.length - 1),
      };
      if (nested && value.length > 0 && pick() < 0.5)
        schema.prefixItems = value.map((item) =>
          schemaFor(item, pick, depth + 1),
        );
      if (nested && pick() < 0.5)
        schema.items =
          value.length > 0
            ? { anyOf: value.map((item) => ({ const: item })) }
            : false;
      else if (schema.prefixItems) schema.items = false;
      return schema;
    }
    if (value !== null && typeof value === 'object') {
      const keys = Object.keys(value);
      const schema: Record<string, unknown> = {
        type: 'object',
        required: keys.filter(() => pick() < 0.5),
      };
      if (nested) {
        schema.properties = Object.fromEntries(
          keys.map((key) => [
            key,
            schemaFor(value[key] ?? null, pick, depth + 1),
          ]),
        );
        if (pick() < 0.5) schema.additionalProperties = false;
      }
      return schema;
    }
    return { type };
  }

  it('never reports doom for any text or byte prefix of a valid document', () => {
    fc.assert(
      fc.property(
        fc.jsonValue({ maxDepth: 3 }),
        fc.array(
          fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true }),
          {
            minLength: 64,
            maxLength: 64,
          },
        ),
        (generated, choices) => {
          const value = generated as Json;
          let next = 0;
          const pick = () => choices[next++ % choices.length] ?? 0;
          const definition = schemaFor(value, pick);
          const compiled = compileSchema(definition);
          expect(compiled.validate(value).valid).toBe(true);
          const text = JSON.stringify(value);
          for (const units of [
            text.split(''),
            Array.from(Buffer.from(text), (byte) => Uint8Array.of(byte)),
          ]) {
            const parser = createParser({
              schema: compiled,
              onEvent(event) {
                expect(event.type).not.toBe('doomed');
              },
            });
            for (const unit of units) parser.write(unit);
            parser.end();
          }
        },
      ),
      { numRuns: 400, seed: 0x4a534f4e },
    );
  });
});

describe('annotation keywords', () => {
  // Draft 2020-12 meta-data vocabulary (validation §9) and core §8.3:
  // annotations never change the validation result, and the meta-schemas
  // require these argument types.
  // https://json-schema.org/draft/2020-12/json-schema-validation#section-9
  // https://json-schema.org/draft/2020-12/json-schema-core#section-8.3
  it('compiles an LLM tool parameter schema with descriptions and defaults', () => {
    const schema = compileSchema({
      $comment: 'Synthetic tool definition',
      title: 'lookup',
      description: 'Look up a synthetic record',
      type: 'object',
      properties: {
        city: { type: 'string', description: 'City name', examples: ['Oslo'] },
        units: {
          enum: ['metric', 'imperial'],
          default: 'metric',
          deprecated: false,
          readOnly: false,
          writeOnly: false,
        },
      },
      required: ['city'],
      additionalProperties: false,
    });
    expect(schema.validate({ city: 'Oslo' }).valid).toBe(true);
    expect(schema.validate({ city: 3 }).valid).toBe(false);
  });

  it.each([
    ['title', 1],
    ['description', null],
    ['$comment', []],
    ['deprecated', 'yes'],
    ['readOnly', 0],
    ['writeOnly', {}],
    ['examples', 'one'],
    ['default', Number.NaN],
  ])('rejects a malformed %s argument', (keyword, argument) => {
    expect(() => compileSchema({ [keyword]: argument })).toThrow(
      expect.objectContaining({ keyword }),
    );
  });

  it.each(['#/default', '#/examples/0'])(
    'does not treat an annotation value as a schema for %s',
    (ref) => {
      expect(() =>
        compileSchema({
          default: { type: 'string' },
          examples: [{ type: 'string' }],
          $ref: ref,
        }),
      ).toThrow(expect.objectContaining({ keyword: '$ref' }));
    },
  );
});
