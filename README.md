# jsonmend

jsonmend parses strict JSON incrementally from text or UTF-8 bytes. It reports partial snapshots or changed paths, preserves exact number spellings, and reads NDJSON and concatenated values.

Clone this repository, run `npm ci`, then run `npm run build` with a current release of Node.js 22 or 24. To use the built library in another project, install it from the local checkout. The build includes the ESM and CommonJS entry points, TypeScript declarations, and the `jsonmend` CLI.

```js
import assert from 'node:assert/strict';
import { createParser } from 'jsonmend';

const parser = createParser({ numberMode: 'string' });
parser.write('{"total":');
parser.write(new TextEncoder().encode('9007199254740993}'));

assert.deepEqual(parser.end(), { total: '9007199254740993' });
```

Use `extractJson` to read a JSON payload from an answer wrapped in prose or a Markdown fence.

```js
import assert from 'node:assert/strict';
import { extractJson } from 'jsonmend';

assert.deepEqual(extractJson('Result: {"ready":[true]}'), { ready: [true] });
```

Opt in with createParser({ mode: 'repair' }) or jsonmend --repair to fix common LLM output and get source-positioned diagnostics. See the [repair reference](docs/repair.md) for the supported edits and literal policies.

Compile a draft 2020-12 subset schema with `jsonmend/schema` to validate each streamed record, detect prefixes that cannot become valid, or opt in to numeric coercion. The [schema reference](docs/schemas.md) shows how to validate the final value with Zod through Standard Schema. The adapter also supports Valibot.

Use [`jsonmend/llm`](docs/llm.md) to assemble function arguments and read partial snapshots from OpenAI Chat Completions, OpenAI Responses, and Anthropic Messages streams.

Use `jsonmend` with a file path or feed it standard input. Pass `--schema s.json` to validate with a schema file. The `--partial` option emits snapshot JSON lines. The `--ndjson` option reads one value per line. See the [strict parser reference](docs/strict-json.md) for limits, events, framing, extraction, and CLI exit codes.

The [benchmarks](docs/benchmarks.md) report parsing throughput. CI checks the core entry point against an 8 KiB gzip budget.

[Leia em português](README.pt-BR.md)
