# API reference

Import `jsonmend` for parsing and extraction, `jsonmend/schema` for validation, and `jsonmend/llm` for tool-call arguments. Each entry point supports ESM and CommonJS and includes TypeScript declarations.

## Runtime support

The CLI runs on Node.js 22 and later. For browser-native modules, serve the entire `dist` directory and import its `index.js`, `schema.js`, or `llm.js` by URL. Keep the shared chunks beside the entry points. Browser-like smoke tests load the built modules in an isolated JavaScript realm with the Web `TextEncoder` and relative module linking. The smoke tests cover decoding and parsing without Node globals. Browser engine integration is outside their scope. Deno and Bun run the built ESM directly in CI.

## `jsonmend`

### `createParser(options?)`

Creates an independent synchronous parser. `write(chunk)` consumes a `string` or `Uint8Array`. `end()` validates EOF and returns the value for `single` framing or an array of records for `ndjson` and `concatenated`. In repair mode, `end()` wraps that same value or record array in a `RepairResult` with `diagnostics` and `truncated`.

| Option            | Default       | Effect                                                                                                |
| ----------------- | ------------- | ----------------------------------------------------------------------------------------------------- |
| `mode`            | `'strict'`    | Select `'repair'` to enable [repair heuristics](repair.md).                                           |
| `framing`         | `'single'`    | Switch to `'ndjson'` or `'concatenated'` for multiple records.                                        |
| `numberMode`      | `'number'`    | Use `'string'` for exact tokens or `'bigint'` for plain integers and exact strings for other numbers. |
| `partial`         | `'off'`       | Ask for `'snapshot'` or `'patch'` events with an `onEvent` handler.                                   |
| `onEvent`         | None          | Receive parser events synchronously.                                                                  |
| `maxDepth`        | 512           | Limit simultaneously open containers.                                                                 |
| `maxStringLength` | 1,048,576     | Limit decoded UTF-16 units per string or key.                                                         |
| `maxNumberLength` | 1,024         | Limit source characters per number.                                                                   |
| `maxTotalSize`    | 8,388,608     | Count bytes from byte chunks and UTF-16 units from string chunks.                                     |
| `schema`          | None          | Validate records with a compiled schema. Requires the default number mode.                            |
| `coerce`          | `false`       | Enable [numeric coercion](schemas.md#coercion) with a compiled schema.                                |
| `literalPolicy`   | `'normalize'` | In repair mode, choose `'normalize'`, `'reject'`, or `'string'`.                                      |

Limits must be non-negative safe integers. `operations` exposes the parser's work counter for instrumentation. Its increments are implementation details. A successful `end()` is idempotent. A write after completion or a reentrant call from an event handler throws a `TypeError`.

| Event `type` | Fields and timing                                                                                        |
| ------------ | -------------------------------------------------------------------------------------------------------- |
| `key`        | `key` and JSON Pointer `path` after the key is read.                                                     |
| `value`      | Committed `value`, emitted once per record.                                                              |
| `partial`    | `path` and `status` (`'inProgress'` or `'complete'`), plus `mode` and either `snapshot` or `operations`. |
| `error`      | The first `JsonParseError`, which the parser also throws.                                                |
| `diagnostic` | A repair `diagnostic` with `kind`, `offset`, and `message`.                                              |
| `doomed`     | A schema `issue` when the parser can rule out a valid completion.                                        |
| `coercion`   | A committed coercion `diagnostic` with `kind`, `path`, `from`, `to`, `offset`, and `message`.            |

A `PartialSnapshot` has a provisional `value` (possibly `undefined`), `completed`, and `inProgress`. The latter two properties contain JSON Pointers. Patch operations have `op`, `path`, and `value`. See [event boundaries and cost](strict-json.md#events).

```js
import assert from 'node:assert/strict';
import { createParser, JsonParseError } from 'jsonmend';

// Each LF ends its own JSON record. jsonmend also accepts the final record at EOF.
// https://github.com/ndjson/ndjson-spec#31-serialization
const parser = createParser({ framing: 'ndjson' });
parser.write('{"count":1}\r\n');
parser.write('{"count":2}');
assert.deepEqual(parser.end(), [{ count: 1 }, { count: 2 }]);

// Two JSON values on the same physical line violate NDJSON framing.
const invalid = createParser({ framing: 'ndjson' });
assert.throws(() => invalid.write('true false\n'), JsonParseError);
```

### `extractJson(text, options?)`

Reads one payload from a complete string. It accepts `mode`, `numberMode`, and the same four limits as `createParser`. In repair mode it also accepts `literalPolicy` and returns `RepairResult`. See [payload selection](strict-json.md#extracting-a-payload) and [repair ambiguities](repair.md#edits-and-ambiguities).

### `JsonParseError` and public types

`JsonParseError` extends `SyntaxError` and exposes `code`, `offset` (zero-based UTF-16), `line`, and `column` (one-based). Codes are `SYNTAX`, `INVALID_UTF8`, `MAX_DEPTH`, `MAX_STRING_LENGTH`, `MAX_NUMBER_LENGTH`, `MAX_TOTAL_SIZE`, and `SCHEMA`.

`JsonValue` includes objects, arrays, and `JsonScalar` values, including `bigint` in exact integer mode. `Parser`, `ParserOptions`, `ParserFraming`, `ParserEvent`, `PartialSnapshot`, and `PatchOperation` describe strict parsing. `RepairParser`, `RepairOptions`, `RepairParserEvent`, `RepairDiagnostic`, `RepairDiagnosticKind`, `RepairResult`, and `ParserCoercionDiagnostic` describe repairs and their reporting. `ExtractJsonOptions` and `RepairExtractOptions` describe extraction. `ParseErrorCode` is the union of codes above.

## `jsonmend/schema`

| Export                                     | Contract                                                                                                                   |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `compileSchema(source)`                    | Compile a JSON Schema subset definition. Throws `SchemaDefinitionError` for an invalid definition.                         |
| `CompiledSchema.validate(value, options?)` | Return `{ valid: true, value, diagnostics }` or `{ valid: false, issue }`. Set `coerce: true` to allow numeric conversion. |
| `validateStandard(schema, value)`          | Await a Standard Schema v1 result with `value` or `issues`. The validator can transform the value.                         |
| `SchemaDefinitionError`                    | Extends `TypeError` with a schema `path` and `keyword`.                                                                    |
| `SchemaValidationError`                    | Extends `JsonParseError` with code `SCHEMA` and an instance `issue`.                                                       |

Types include `CompiledSchema`, `SchemaValidationOptions`, `SchemaResult`, `SchemaIssue`, `CoercionDiagnostic`, `StandardSchema`, `StandardSchemaIssue`, and `StandardSchemaResult`. See [supported keywords, prefix checks, and format rules](schemas.md).

## `jsonmend/llm`

`createToolCallAccumulator(provider, options?)` accepts `'openai-chat'`, `'openai-responses'`, or `'anthropic'`. `write(event)` accepts a decoded event and returns the latest `ToolCallPartial` for each fragment that advances parsing. `end()` returns `ToolCallResult` entries in first-seen order, each with a parsed object or an error. Options include `maxCalls` (default 128) and the same limits and number modes as the strict parser.

Types include `ToolCallAccumulator`, `ToolCallProvider`, `ToolCallOptions`, `ToolCallIdentity`, `ToolCallPartial`, and `ToolCallResult`. See [event shapes and limitations](llm.md).
