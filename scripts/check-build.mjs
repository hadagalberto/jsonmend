import console from 'node:console';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { URL } from 'node:url';
import { gzipSync } from 'node:zlib';
import vm from 'node:vm';
import { createParser } from 'jsonmend';

const cjs = createRequire(import.meta.url)('jsonmend');
const esm = readFileSync(new URL('../dist/index.js', import.meta.url));
const size = gzipSync(esm).byteLength;
assert.ok(size <= 8 * 1024, 'Core ESM gzip exceeds 8 KiB: ' + size + ' bytes');
const module = { exports: {} };
vm.runInNewContext(
  readFileSync(new URL('../dist/index.cjs', import.meta.url), 'utf8'),
  {
    module,
    exports: module.exports,
  },
);
for (const factory of [
  createParser,
  cjs.createParser,
  module.exports.createParser,
]) {
  const parser = factory();
  parser.write('["a",');
  parser.write('42]');
  // Compare cross-realm result values using JSON text.
  assert.equal(JSON.stringify(parser.end()), '["a",42]');
}
console.log('Core ESM gzip: ' + size + ' bytes (budget 8192)');
