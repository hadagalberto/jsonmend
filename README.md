# jsonmend

jsonmend parses strict JSON incrementally from text or UTF-8 bytes. It can report partial results before the stream ends and preserve exact number spellings.

Clone this repository, run `npm ci`, then run `npm run build` with a current release of Node.js 22 or 24. To use the built library in another project, install it from the local checkout. The build includes the ESM and CommonJS entry points, TypeScript declarations, and the `jsonmend` CLI.

```js
import assert from 'node:assert/strict';
import { createParser } from 'jsonmend';

const parser = createParser({ numberMode: 'string' });
parser.write('{"total":');
parser.write(new TextEncoder().encode('9007199254740993}'));

assert.deepEqual(parser.end(), { total: '9007199254740993' });
```

Use `jsonmend` with a file path or feed it standard input. The `--partial` option emits snapshot JSON lines. See the [strict parser reference](docs/strict-json.md) for limits, events, error coordinates, CLI exit codes, and corpus decisions.

[Leia em português](README.pt-BR.md)
