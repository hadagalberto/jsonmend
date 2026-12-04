import console from 'node:console';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { URL } from 'node:url';
import { gzipSync } from 'node:zlib';
import vm from 'node:vm';
import ts from 'typescript';
import { createParser } from 'jsonmend';
import { createToolCallAccumulator } from 'jsonmend/llm';
import { compileSchema, SchemaValidationError } from 'jsonmend/schema';

const require = createRequire(import.meta.url);
const cjs = require('jsonmend');
const cjsSchema = require('jsonmend/schema');
const cjsLlm = require('jsonmend/llm');
const dist = new URL('../dist/', import.meta.url);
const measured = new Set();
function measureEsm(file) {
  if (measured.has(file)) return 0;
  measured.add(file);
  const source = readFileSync(new URL(file, dist), 'utf8');
  let size = gzipSync(source).byteLength;
  for (const { fileName } of ts.preProcessFile(source).importedFiles) {
    assert.match(fileName, /^\.\/[\w-]+\.js$/);
    size += measureEsm(fileName);
  }
  return size;
}
const size = measureEsm('./index.js');
assert.ok(size <= 8 * 1024, 'Core ESM gzip exceeds 8 KiB: ' + size + ' bytes');

const browser = vm.createContext();
const browserModules = new Map();
function loadBrowser(file) {
  if (browserModules.has(file)) return browserModules.get(file).exports;
  const module = { exports: {} };
  browserModules.set(file, module);
  const source = readFileSync(new URL(file, dist), 'utf8');
  const execute = vm.runInContext(
    '(function (module, exports, require) {\n' + source + '\n})',
    browser,
  );
  execute(module, module.exports, (dependency) => {
    assert.match(dependency, /^\.\/[\w-]+\.cjs$/);
    return loadBrowser(dependency);
  });
  return module.exports;
}
const browserCore = loadBrowser('./index.cjs');
const browserSchema = loadBrowser('./schema.cjs');
for (const [factory, compile, SchemaError] of [
  [createParser, compileSchema, SchemaValidationError],
  [cjs.createParser, cjsSchema.compileSchema, cjsSchema.SchemaValidationError],
  [
    browserCore.createParser,
    browserSchema.compileSchema,
    browserSchema.SchemaValidationError,
  ],
]) {
  const parser = factory();
  parser.write('["a",');
  parser.write('42]');
  // Compare cross-realm result values using JSON text.
  assert.equal(JSON.stringify(parser.end()), '["a",42]');
  const repair = factory({ mode: 'repair' });
  repair.write('{ready:True,}');
  const { value, diagnostics, truncated } = repair.end();
  assert.equal(JSON.stringify(value), '{"ready":true}');
  assert.equal(
    JSON.stringify(diagnostics.map(({ kind }) => kind)),
    '["unquoted-key","literal","trailing-comma"]',
  );
  assert.equal(truncated, false);

  // Compile from data in the same realm as the schema compiler.
  const schema = compile(true);
  const checked = factory({ schema });
  checked.write('42');
  assert.equal(checked.end(), 42);
  const rejected = factory({ schema: compile(false) });
  rejected.write('42');
  assert.throws(() => rejected.end(), SchemaError);
}
const browserLlm = loadBrowser('./llm.cjs');
for (const factory of [
  createToolCallAccumulator,
  cjsLlm.createToolCallAccumulator,
  browserLlm.createToolCallAccumulator,
]) {
  const accumulator = factory('openai-responses');
  accumulator.write({
    type: 'response.function_call_arguments.delta',
    item_id: 'item-a',
    output_index: 0,
    delta: '{"ready":true}',
  });
  assert.equal(
    JSON.stringify(accumulator.end()),
    '[{"index":0,"id":"item-a","value":{"ready":true}}]',
  );
}
console.log('Core ESM gzip: ' + size + ' bytes (budget 8192)');
