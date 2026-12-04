import { readFileSync } from 'node:fs';
import { compileFunction, createContext, runInContext } from 'node:vm';
import ts from 'typescript';
import { expect, it } from 'vitest';

const dist = new URL('../dist/', import.meta.url);
const browser = createContext(
  { TextEncoder },
  { codeGeneration: { strings: false, wasm: false } },
);
const modules = new Map<string, object>();

function loadBrowserModule(file: string): object {
  expect(file).toMatch(/^\.\/[\w-]+\.js$/);
  const loaded = modules.get(file);
  if (loaded) return loaded;

  const exports = {};
  modules.set(file, exports);
  // Adapt static module syntax for the isolated realm. Only relative
  // distribution chunks are linkable, and the realm has no Node globals.
  const source = readFileSync(new URL(file, dist), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const evaluate = compileFunction(outputText, ['exports', 'require'], {
    parsingContext: browser,
  }) as (exports: object, link: typeof loadBrowserModule) => void;
  evaluate(exports, loadBrowserModule);
  return exports;
}

it('loads the core ESM build in a browser-like realm and decodes split UTF-8', () => {
  const { createParser } = loadBrowserModule(
    './index.js',
  ) as typeof import('../src/index.js');
  // RFC 8259 §§4, 5 and 8.1 and the host JSON implementation provide the oracle.
  // https://www.rfc-editor.org/rfc/rfc8259.html
  const input = '{"tiles":["\u{1f600}",true]}';
  const parser = createParser();
  for (const byte of new TextEncoder().encode(input)) {
    parser.write(Uint8Array.of(byte));
  }
  expect(parser.end()).toEqual(JSON.parse(input));
});

it('rejects malformed UTF-8 and keeps an adversarial key as data in the browser-like realm', () => {
  const { createParser } = loadBrowserModule(
    './index.js',
  ) as typeof import('../src/index.js');
  // RFC 3629 §4 forbids C0 as a lead byte, including an overlong NUL.
  // https://www.rfc-editor.org/rfc/rfc3629.html#section-4
  const invalid = createParser();
  expect(() => {
    invalid.write(Uint8Array.of(0x22, 0xc0, 0x80, 0x22));
  }).toThrow(expect.objectContaining({ code: 'INVALID_UTF8', offset: 1 }));

  // JSON.parse treats __proto__ as an own property without inheriting its value.
  const input = '{"__proto__":{"polluted":true}}';
  const repaired = createParser({ mode: 'repair' });
  repaired.write(input.slice(0, -1) + ',}');
  const { value } = repaired.end();
  expect(value).toEqual(JSON.parse(input));
  expect(Object.hasOwn(value as object, '__proto__')).toBe(true);
  expect(value).not.toHaveProperty('polluted');
});

it('loads the schema and LLM ESM entries in the browser-like realm', () => {
  const { createParser } = loadBrowserModule(
    './index.js',
  ) as typeof import('../src/index.js');
  const { compileSchema, SchemaValidationError } = loadBrowserModule(
    './schema.js',
  ) as typeof import('../src/schema.js');
  const { createToolCallAccumulator } = loadBrowserModule(
    './llm.js',
  ) as typeof import('../src/llm.js');

  // Under draft 2020-12 §6.2.4, 2 is valid and 1 falls below the inclusive minimum.
  // https://json-schema.org/draft/2020-12/json-schema-validation#section-6.2.4
  const schemaSource: unknown = runInContext('({ minimum: 2 })', browser);
  const schema = compileSchema(schemaSource);
  const valid = createParser({ schema });
  valid.write('2');
  expect(valid.end()).toBe(2);
  const invalid = createParser({ schema });
  invalid.write('1');
  expect(() => invalid.end()).toThrow(SchemaValidationError);

  // Concatenating the two deltas yields a one-member JSON object.
  const argumentStream = createToolCallAccumulator('openai-responses');
  for (const delta of ['{"tiles":', '2}']) {
    argumentStream.write({
      type: 'response.function_call_arguments.delta',
      item_id: 'item-example',
      output_index: 0,
      delta,
    });
  }
  expect(argumentStream.end()).toEqual([
    { index: 0, id: 'item-example', value: { tiles: 2 } },
  ]);
});
