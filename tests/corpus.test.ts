import { readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createParser, JsonParseError } from '../src/index.js';

const directory = new URL(
  './fixtures/JSONTestSuite/test_parsing/',
  import.meta.url,
);
const files = readdirSync(directory).sort();
const decisions = readFileSync(
  new URL('../docs/strict-json.md', import.meta.url),
  'utf8',
);
const optional = new Map(
  Array.from(
    decisions.matchAll(/^\| \x60(i_[^ ]+\.json)\x60 +\| (Accept|Reject) +\|/gm),
    ([, filename, decision]) => [filename, decision],
  ),
);
const decoder = new TextDecoder('utf-8', { fatal: true });

function read(name: string) {
  return readFileSync(new URL(encodeURIComponent(name), directory));
}

function parse(bytes: Uint8Array) {
  const parser = createParser();
  parser.write(bytes);
  return parser.end();
}

// The upstream suite defines mandatory acceptance/rejection and optional behavior.
// https://github.com/nst/JSONTestSuite/tree/1ef36fa01286573e846ac449e8683f8833c5b26a/test_parsing
it('contains every pinned fixture and documents each implementation-defined case', () => {
  expect(files.filter((name) => name.startsWith('y_'))).toHaveLength(95);
  expect(files.filter((name) => name.startsWith('n_'))).toHaveLength(188);
  expect(files.filter((name) => name.startsWith('i_'))).toHaveLength(35);
  expect([...optional.keys()].sort()).toEqual(
    files.filter((name) => name.startsWith('i_')),
  );
});

it.each(files.filter((name) => name.startsWith('y_')))('accepts %s', (name) => {
  const bytes = read(name);
  expect(parse(bytes)).toStrictEqual(JSON.parse(decoder.decode(bytes)));
});

it.each(files.filter((name) => name.startsWith('n_')))('rejects %s', (name) => {
  expect(() => parse(read(name))).toThrow(JsonParseError);
});

it.each(files.filter((name) => name.startsWith('i_')))(
  'follows the documented decision for %s',
  (name) => {
    const bytes = read(name);
    if (optional.get(name) === 'Accept') {
      const expected: unknown = JSON.parse(decoder.decode(bytes));
      expect(parse(bytes)).toStrictEqual(expected);
    } else {
      expect(() => decoder.decode(bytes)).toThrow(TypeError);
      expect(() => parse(bytes)).toThrow(JsonParseError);
    }
  },
);
