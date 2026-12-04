# jsonmend

jsonmend incrementally parses JSON from text or UTF-8 byte chunks. Use it to preview streaming output, repair common syntax mistakes in LLM answers, or detect when a stream can no longer satisfy a schema. The library and CLI have zero runtime dependencies.

[Leia em português](README.pt-BR.md)

## Install from Git

Use a current patch release of Node.js 22 or 24 to build from source. In your project, run `npm install git+https://github.com/hadagalberto/jsonmend.git`. Append `#` and a commit SHA to the URL to pin a revision. npm builds the package from source during installation.

To build from a checkout, run `git clone https://github.com/hadagalberto/jsonmend.git`, enter the checkout, and run `npm ci` to install development dependencies and build. Run `npm pack` to create a local tarball and install it with `npm install` followed by its path from your project. This also works when your project disables dependency lifecycle scripts. The package includes ESM, CommonJS, TypeScript declarations, and the Node.js CLI.

## Read a stream

```js
import assert from 'node:assert/strict';
import { createParser } from 'jsonmend';

// The integer exceeds JavaScript's safe range. Its exact decimal spelling is the input token.
const parser = createParser({ numberMode: 'string' });
parser.write('{"total":');
parser.write(new TextEncoder().encode('9007199254740993}'));
assert.deepEqual(parser.end(), { total: '9007199254740993' });
```

Pass `partial: 'snapshot'` or `partial: 'patch'` with an `onEvent` handler to receive previews. Set `framing: 'ndjson'` or `framing: 'concatenated'` to read several records.

## Extract and repair JSON

```js
import assert from 'node:assert/strict';
import { extractJson, JsonParseError } from 'jsonmend';

const input = "Result: {status: 'ready',}";
// RFC 8259 §4 requires quoted keys and a member after each comma.
// https://www.rfc-editor.org/rfc/rfc8259.html#section-4
assert.throws(() => extractJson(input), JsonParseError);

// Quote the key and string with double quotes, remove the trailing comma,
// and parse the object without the introductory prose.
const result = extractJson(input, { mode: 'repair' });
assert.deepEqual(result.value, { status: 'ready' });
assert.equal(result.truncated, false);
assert.deepEqual(
  result.diagnostics.map(({ kind }) => kind),
  ['prose', 'unquoted-key', 'quotes', 'trailing-comma'],
);
```

## CLI

After installation, use `npm exec -- jsonmend --help` to see the options. The CLI reads a file path or standard input. Use `--repair` for tolerant parsing, `--schema` with a schema file to validate records, `--ndjson` for one record per line, and `--partial` for snapshot JSON lines. See the [CLI exit codes and output formats](docs/strict-json.md#cli).

## Reference

- [API reference](docs/api.md) for `jsonmend`, `jsonmend/schema`, and `jsonmend/llm`.
- [Strict parsing and extraction](docs/strict-json.md) covers limits, events, and framing.
- [Repair heuristics](docs/repair.md) and [differences from jsonrepair](docs/divergences.md).
- [Schemas and prefix validity](docs/schemas.md) covers the draft 2020-12 subset, early rejection, numeric coercion, and Standard Schema.
- [LLM tool calls](docs/llm.md) covers OpenAI Chat Completions, OpenAI Responses, and Anthropic Messages.

The ESM build can be used in modern browsers, Deno, and Bun. See [runtime support](docs/api.md#runtime-support), the [8 KiB core gzip budget](docs/benchmarks.md), and the [changelog](CHANGELOG.md).
