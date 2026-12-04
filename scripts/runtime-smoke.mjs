import { createParser } from '../dist/index.js';

const parser = createParser();
const bytes = new globalThis.TextEncoder().encode('["\u{1f600}",true]');
for (const byte of bytes) parser.write(Uint8Array.of(byte));
if (JSON.stringify(parser.end()) !== '["\u{1f600}",true]') {
  throw new Error('Unexpected JSON from runtime smoke test');
}
