# jsonmend — streaming, repairing, schema-aware JSON for LLM output

## Purpose

LLMs emit JSON that arrives in chunks, is often wrapped in prose or markdown fences, may be truncated, and frequently violates the grammar (trailing commas, single quotes, Python literals, comments). Applications want partial results while the stream is still running and want to stop early when the output can no longer match the expected schema. `jsonmend` is a zero-dependency TypeScript library and CLI that does all of this with linear-time incremental parsing.

## Strict streaming parser

- RFC 8259 compliant in strict mode. Validate against the JSONTestSuite corpus (https://github.com/nst/JSONTestSuite): every `y_` file accepted with the same value as `JSON.parse`, every `n_` file rejected; document the decision for each `i_` file.
- Incremental: `const p = createParser(options); p.write(chunk); p.end()`. Chunk boundaries may fall anywhere: inside strings, escapes, `\u` sequences, surrogate pairs, numbers, literals. Accepts `string` and `Uint8Array` (UTF-8, including multi-byte sequences split across chunks; invalid UTF-8 is an error in strict mode).
- Total work is O(n) in input size regardless of chunking. No re-parsing of earlier input. Prove with an operation-count test, not wall-clock.
- Events: `value` (complete top-level value), `partial` (snapshot of the value so far, with paths of completed and in-progress nodes), `key`, `error` (position: offset, line, column). Snapshots are cheap: structural sharing, and an option to emit only changed paths (JSON Patch RFC 6902 style ops).
- Limits: max depth, max string length, max number length, max total size — all configurable, with safe defaults.
- Numbers: preserve exact source text on request (BigInt / decimal-string mode) so large integers and decimals are not rounded.
- Strict-mode positions count UTF-16 units after decoding so equivalent text and byte streams report the same coordinates. Accept one leading BOM for interoperability. Follow JavaScript for duplicate names and escaped surrogate units to match the strict-mode differential oracle.
- Single-value framing emits the final value after successful end-of-input validation. Opt-in `ndjson` and `concatenated` framing emit each validated record at its boundary and return the ordered values from `end()`. Framing preserves strict JSON grammar within each record, resets event paths at each root, and keeps positions and limits relative to the stream. NDJSON uses LF or CRLF, accepts an unterminated final record, and ignores blank lines. Concatenated framing consumes numbers maximally so adjacent digits stay together and leading zeroes remain invalid.
- Partial events follow grammar boundaries so their order is independent of chunking. Snapshots render lazily and patches compute pointers on demand so callers can choose the cost of inspecting partial results. The O(n) bound covers parser work at fixed limits. Rendering requested output, evaluating application-supplied regular expressions, and native number conversion with increased number-length limits have separate costs.

## Repair mode

Opt-in tolerant parsing that records every repair as a diagnostic `{kind, offset, message}`:
- prose before/after the JSON, markdown code fences, and multiple JSON values in one stream. Extraction and framing already expose these capabilities for strict JSON payloads. Repair mode will additionally record diagnostics and allow repaired payloads.
- trailing commas, missing commas between values where unambiguous, comments (`//`, `/* */`, `#`);
- single-quoted and smart-quoted strings, unquoted keys, unescaped control characters/newlines inside strings, invalid escapes;
- Python/JS literals (`True`, `False`, `None`, `undefined`, `NaN`, `Infinity`) with a configurable policy;
- truncated input: close open strings, arrays and objects at end of stream, and mark the result `truncated`.
Every repair heuristic is documented with its ambiguity and has tests. Differential tests against the `jsonrepair` package as an oracle where semantics overlap; every divergence is listed in `docs/divergences.md` with the reason.

Set `mode: 'repair'` on `createParser` or `extractJson`. The result contains `value`, `diagnostics`, and `truncated`. Each edit also emits a `diagnostic` event with the original UTF-16 offset. Framing remains explicit because callers decide whether to receive one value or a sequence. An explicitly framed record boundary is valid input and needs no repair diagnostic. In concatenated framing, a number commits at whitespace, EOF, a recognized comment boundary or the start of the next value. Array and object punctuation cannot delimit a top-level number.

Single and concatenated repair buffer the bounded source until `end()` because a later eligible Markdown fence takes precedence. NDJSON buffers and repairs each line as it arrives, and only attempts truncation closing for an unterminated final record. The same parsing limits and UTF-8 validation apply to repair, including original text discarded as prose. Payload selection tries one region to keep work linear and avoid silently replacing an invalid candidate with a later one.

The default literal policy maps `True` and `False` to booleans and `None`, `undefined`, `NaN`, and `Infinity` to null. Callers can select string preservation or rejection. Invalid string escapes preserve original backslashes so repairs do not discard possible data. Truncation adds delimiters and rejects input that would require guessing a missing value. These choices and their ambiguities are documented in `docs/repair.md`.

## Schemas

- Built-in JSON Schema validator for a documented subset of draft 2020-12: type, enum, const, properties, required, additionalProperties, items, prefixItems, minItems/maxItems, minLength/maxLength, pattern, minimum/maximum/exclusive*, multipleOf, anyOf/oneOf/allOf/not, $ref/$defs (local only), format (date-time, date, email, uri, uuid — documented strictness). The annotation keywords title, description, $comment, default, examples, deprecated, readOnly and writeOnly are accepted with type-checked arguments and never affect validity (amended 2026-12: LLM tool schemas routinely carry description and default, and rejecting them made such schemas impossible to compile; annotations assert nothing, so accepting them cannot hide a validation gap). Run the official JSON-Schema-Test-Suite (https://github.com/json-schema-org/JSON-Schema-Test-Suite) for every keyword in the subset; unsupported keywords are rejected loudly, never ignored.
- Prefix validity: while streaming, decide whether the partial value can still become valid (e.g. a required key cannot appear after the object closed; a string already longer than maxLength; a number of the wrong type; an enum prefix that matches no member). Emit `doomed` as early as possible so callers can abort the LLM request. Must never report `doomed` for a prefix that has a valid completion (property-tested by generating valid documents and checking every prefix).
- Standard Schema (https://standardschema.dev) adapter so Zod, Valibot and ArkType schemas validate the final value; tests use real Zod and Valibot as dev dependencies.
- Optional schema-guided coercion (`"42"` → 42 when the schema says integer), reported as diagnostics.

Import schema compilation and the Standard Schema adapter from the optional `jsonmend/schema` entry point to keep the core parser within its gzip budget. The built-in validator asserts the documented formats and accepts the draft 2020-12 dialect URI at the root. Local references use JSON Pointers. Recursive references must make progress by descending into a child instance.

A compiled schema validates each record before commit. Strict prefix detection uses facts that cannot change, so object-member checks account for the parser's last-key-wins semantics and numeric checks wait for the token boundary. Repair checks at commit time because the raw prefix can still be affected by payload selection and repairs. Standard Schema runs on the completed value through an async adapter so synchronous parser entry points also work with validators that return a promise.

Coercion follows explicit numeric types through container schemas, local references and conjunctions. It requires a safe, lossless decimal round trip and commits diagnostics only when the full converted value validates. Partial snapshots continue to represent the parsed input. This avoids guessing between branches or applying edits that cannot satisfy the schema.

## LLM helpers

- Accumulate tool-call argument deltas from OpenAI Chat Completions (`tool_calls[].function.arguments` deltas), OpenAI Responses (`response.function_call_arguments.delta`) and Anthropic Messages (`input_json_delta` / `partial_json`) streams, per tool-call index/id, with partial snapshots. Fixtures are hand-written from each provider's official API reference (cite the doc pages); no network, no SDK required at runtime.
- Expose the accumulators through the optional `jsonmend/llm` entry point to keep provider adapters out of the core gzip budget. Accept decoded events from one stream and reuse a strict single-value parser per argument stream. Return partial snapshots during writes and per-call results at `end()` so a syntax error in one tool's arguments does not drop the others. Arguments must form a JSON object. The parser limits apply to each call and the caller can cap the total number of tracked calls.
- `extractJson(text, options?)` finds a strict JSON payload in a full LLM answer. It prefers the first labeled JSON or unlabelled backtick fence. Both strict and repair fence scanning recognize LF, CRLF, and CR as Markdown line endings. Without a fence, it parses a standalone scalar or takes the first object or array beginning in the text. Fenced content must contain exactly one JSON text. Extraction reports source-relative coordinates and applies the size limit to the entire answer. Candidate selection is deterministic and parses a single selected region to avoid unbounded retries on ambiguous prose.

## CLI

`jsonmend [--repair] [--schema s.json] [--ndjson] [--partial] [file|-]` — reads stdin or a file, writes normalised JSON (or JSON-lines of partial snapshots), prints diagnostics to stderr, exit codes documented. Compile the schema from a separate strict JSON file before reading data and validate repaired records after repair. Use the existing exit codes (0 for success, 1 for data or I/O failures including schema errors, and 2 for usage errors) so scripts can keep using the same status handling.

## Quality bar

- TypeScript strict, zero runtime dependencies, ESM + CJS builds with correct `exports` and types (checked by publint and @arethetypeswrong/cli), tree-shakeable, size budget enforced in CI (core parser gzip size documented and bounded).
- Runs in Node ≥ 22, modern browsers, Deno and Bun (smoke tests for Node and a browser-like environment; Deno/Bun smoke where available in CI).
- Tests: vitest; fast-check property tests with fixed seeds and iteration counts (any chunking yields the same events/value as one chunk; strict mode equals JSON.parse on valid JSON; never throws an unexpected exception type on random bytes); JSONTestSuite; JSON-Schema-Test-Suite; coverage ≥ 95 %.
- Benchmarks (opt-in): MB/s for strict, repair and partial modes vs `JSON.parse` baseline and vs other partial-JSON libraries; results in docs.
- CI (GitHub Actions): ubuntu, windows, macos × Node 22 and 24; lint, typecheck, tests, build, package checks.
- Docs: README (en) + README.pt-BR.md, API reference, docs for repair heuristics, schemas/prefix validity, LLM helpers, divergences. Every README example executed by a test.
- npm installs from a Git revision by building the package in its prepare lifecycle. A source checkout can also build and pack a local tarball. This keeps generated distribution files out of Git. Package distribution uses Git and local tarballs exclusively.
