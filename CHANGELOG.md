# Changelog

## 0.1.0 (unreleased)

- Added incremental text and UTF-8 parsing, partial snapshots and patches, exact number modes, and configurable input limits.
- Added Markdown and prose extraction, NDJSON and concatenated framing, and opt-in repair with source-relative diagnostics.
- Added a draft 2020-12 JSON Schema subset, streaming prefix checks, numeric coercion, and Standard Schema validation.
- Added argument accumulators for OpenAI Chat Completions, OpenAI Responses, and Anthropic Messages.
- Added the Node.js CLI, ESM and CommonJS builds, a Git installation path, bilingual READMEs, the API reference, and contributor instructions.
- Added executable documentation examples and browser-like, Deno, and Bun smoke checks alongside the Node.js and package checks.
- Accepted the annotation keywords `title`, `description`, `$comment`, `default`, `examples`, `deprecated`, `readOnly`, and `writeOnly` in schemas, so LLM tool schemas compile.
- Fixed patch events that shared one frozen empty container, which an RFC 6902 applier could not extend.
- Made streaming schema prefix checks independent of nesting depth and counted their work in `parser.operations`.
- Made schema validation, coercion, and number checks iterative, so deeply nested values no longer overflow the call stack.
- Resolved a stopped Anthropic tool block without argument text to its start input, not only to an empty object, matching the official SDK.
