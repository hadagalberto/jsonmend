import { expect, it } from 'vitest';
import { createParser } from '../src/index.js';
import { compileSchema } from '../src/schema.js';

// parser.operations is maintained by the implementation itself, so a loop
// that forgets to increment it is invisible to the bound in parser.test.ts.
// This check counts work independently: it wraps the built-in string, array,
// iterator, regular-expression and object operations that the source uses to
// touch data, and charges each call for the elements it reads or produces.
// Indexing with `text[i]` and string concatenation cannot be intercepted; the
// sources use charAt and arrays, which are charged per call.
type Method = (this: unknown, ...args: unknown[]) => unknown;
type Weight = (self: unknown, args: unknown[], result: unknown) => number;

const size = (value: unknown): number =>
  typeof value === 'string' || Array.isArray(value) || ArrayBuffer.isView(value)
    ? (value as { length: number }).length
    : 0;

function measure(run: () => void): number {
  let cost = 0;
  const restore: (() => void)[] = [];
  const wrap = (target: object, name: PropertyKey, weight: Weight) => {
    const descriptor = Object.getOwnPropertyDescriptor(target, name);
    const original = descriptor?.value as Method | undefined;
    if (!descriptor || typeof original !== 'function') return;
    Object.defineProperty(target, name, {
      ...descriptor,
      value: function (this: unknown, ...args: unknown[]) {
        const result = original.apply(this, args);
        cost += weight(this, args, result);
        return result;
      },
    });
    restore.push(() => {
      Object.defineProperty(target, name, descriptor);
    });
  };
  const one = () => 1;
  const scan: Weight = (self) => 1 + size(self);
  const produce: Weight = (_self, _args, result) => 1 + size(result);
  const counted = (iterator: Iterator<unknown>) => ({
    next() {
      cost++;
      return iterator.next();
    },
    [Symbol.iterator]() {
      return this;
    },
  });
  const typedArray = Object.getPrototypeOf(Uint8Array.prototype) as object;
  for (const target of [String.prototype, Array.prototype, typedArray]) {
    const descriptor = Object.getOwnPropertyDescriptor(target, Symbol.iterator);
    const original = descriptor?.value as Method | undefined;
    if (!descriptor || !original) continue;
    Object.defineProperty(target, Symbol.iterator, {
      ...descriptor,
      value: function (this: unknown) {
        return counted(original.call(this) as Iterator<unknown>);
      },
    });
    restore.push(() => {
      Object.defineProperty(target, Symbol.iterator, descriptor);
    });
  }
  for (const name of ['charAt', 'charCodeAt', 'codePointAt', 'at'])
    wrap(String.prototype, name, one);
  for (const name of ['slice', 'substring', 'repeat', 'padStart', 'padEnd'])
    wrap(String.prototype, name, produce);
  for (const name of [
    'indexOf',
    'lastIndexOf',
    'includes',
    'startsWith',
    'endsWith',
    'search',
    'match',
    'matchAll',
    'replace',
    'replaceAll',
    'split',
    'trim',
    'trimStart',
    'trimEnd',
    'toLowerCase',
    'toUpperCase',
    'normalize',
    'localeCompare',
  ])
    wrap(String.prototype, name, scan);
  for (const name of ['at', 'push', 'pop', 'shift', 'unshift'])
    wrap(Array.prototype, name, one);
  for (const name of [
    'join',
    'slice',
    'concat',
    'map',
    'filter',
    'indexOf',
    'lastIndexOf',
    'includes',
    'every',
    'some',
    'find',
    'findIndex',
    'forEach',
    'reduce',
    'reverse',
    'sort',
    'splice',
    'flat',
    'flatMap',
    'fill',
    'entries',
    'keys',
    'values',
    'toReversed',
    'toSorted',
  ])
    wrap(Array.prototype, name, scan);
  for (const name of ['slice', 'subarray']) wrap(typedArray, name, produce);
  for (const name of ['indexOf', 'includes', 'join'])
    wrap(typedArray, name, scan);
  // Regular expressions: a sticky or global search reads from lastIndex to the
  // end of its match; another search can read the whole input.
  for (const name of ['exec', 'test']) {
    const descriptor = Object.getOwnPropertyDescriptor(RegExp.prototype, name);
    const original = descriptor?.value as Method | undefined;
    if (!descriptor || !original) continue;
    Object.defineProperty(RegExp.prototype, name, {
      ...descriptor,
      value: function (this: RegExp, ...args: unknown[]) {
        const input = String(args[0]);
        const from = this.sticky || this.global ? this.lastIndex : 0;
        const result = original.apply(this, args);
        const to =
          this.sticky || this.global
            ? Math.max(this.lastIndex, from)
            : input.length;
        cost += 1 + (this.sticky || this.global ? to - from : to);
        return result;
      },
    });
    restore.push(() => {
      Object.defineProperty(RegExp.prototype, name, descriptor);
    });
  }
  for (const name of [
    'keys',
    'values',
    'entries',
    'assign',
    'freeze',
    'fromEntries',
    'getOwnPropertyNames',
  ])
    wrap(Object, name, (_self, args, result) => {
      const target = args[0];
      return (
        1 +
        size(result) +
        (target !== null && typeof target === 'object'
          ? Reflect.ownKeys(target).length
          : 0)
      );
    });
  for (const name of ['from', 'of']) wrap(Array, name, produce);
  for (const name of ['parse', 'stringify'])
    wrap(JSON, name, (_self, args, result) => 1 + size(args[0]) + size(result));
  wrap(String, 'fromCharCode', one);
  wrap(String, 'fromCodePoint', one);
  try {
    run();
  } finally {
    for (const undo of restore.reverse()) undo();
  }
  return cost;
}

const encoder = new TextEncoder();
const schema = compileSchema({
  $defs: {
    node: {
      anyOf: [
        { type: 'array', items: { $ref: '#/$defs/node' } },
        { type: 'object', additionalProperties: { $ref: '#/$defs/node' } },
        { type: 'string', maxLength: 1_000_000 },
        { type: 'number' },
      ],
    },
  },
  $ref: '#/$defs/node',
});

const shapes: Record<string, (n: number) => string> = {
  string: (n) => '"' + 'a'.repeat(n) + '"',
  escapes: (n) => '"' + '\\u00e9\\n'.repeat(n / 8) + '"',
  astral: (n) => '"' + '\u{1f600}'.repeat(n / 2) + '"',
  wide: (n) => '[' + '0,'.repeat(n / 2) + '0]',
  members: (n) =>
    '{' +
    Array.from({ length: n / 8 }, (_, i) => '"k' + String(i) + '":1').join(
      ',',
    ) +
    '}',
  deep: (n) => '['.repeat(n / 2) + ']'.repeat(n / 2),
  number: (n) => '1' + '0'.repeat(n - 2) + '1',
};

const modes: Record<string, () => object> = {
  strict: () => ({ maxDepth: 1 << 20, maxNumberLength: 1 << 20 }),
  snapshot: () => ({
    maxDepth: 1 << 20,
    maxNumberLength: 1 << 20,
    partial: 'snapshot',
    onEvent() {},
  }),
  patch: () => ({
    maxDepth: 1 << 20,
    maxNumberLength: 1 << 20,
    partial: 'patch',
    onEvent() {},
  }),
  schema: () => ({
    maxDepth: 1 << 20,
    maxNumberLength: 1 << 20,
    schema,
    onEvent() {},
  }),
  repair: () => ({
    maxDepth: 1 << 20,
    maxNumberLength: 1 << 20,
    mode: 'repair',
  }),
};

it.each(Object.keys(shapes))(
  'charges a bounded amount of built-in work per input unit for %s input',
  (shape) => {
    const build = shapes[shape] as (n: number) => string;
    for (const [mode, options] of Object.entries(modes)) {
      // The number shape is a single token whose native conversion cost is
      // excluded from the bound when maxNumberLength is raised (SPEC.md).
      if (shape === 'number' && mode !== 'strict') continue;
      // Schema validation recurses per nesting level (docs/schemas.md, known
      // limitations). tests/schema.test.ts bounds its work up to depth 400.
      if (shape === 'deep' && mode === 'schema') continue;
      const perUnit = [1024, 4096, 16384].map((n) => {
        const text = build(n);
        let total = 0;
        for (const input of [text, encoder.encode(text)]) {
          total +=
            measure(() => {
              const parser = createParser(options() as never);
              for (let i = 0; i < input.length; i++)
                parser.write(input.slice(i, i + 1));
              parser.end();
            }) / input.length;
        }
        return total / 2;
      });
      const [small = 0, , large = 0] = perUnit;
      // Linear work keeps the cost per input unit flat as the input grows 16
      // times. Re-reading earlier input on each chunk would grow it with n.
      expect([mode, large]).toEqual([mode, expect.any(Number)]);
      expect(large, mode + ' ' + perUnit.join(', ')).toBeLessThanOrEqual(
        1.5 * small + 1,
      );
      // A schema adds work proportional to its size for every value.
      expect(large, mode).toBeLessThanOrEqual(mode === 'schema' ? 256 : 64);
      if (process.env.JSONMEND_WORK_REPORT === '1')
        console.log(shape, mode, perUnit.map((x) => x.toFixed(1)).join(' '));
    }
  },
  // Each case parses about 21,000 units one at a time in five modes under
  // instrumentation. The timeout only guards against a hang; the bound is
  // on counted work, never on wall-clock time.
  60_000,
);
