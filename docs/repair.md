# Repair mode

Use `createParser({ mode: 'repair' })` for a stream or `extractJson(text, { mode: 'repair' })` for a full answer. Both return a frozen result with `value`, `diagnostics`, and `truncated`. The diagnostics array is frozen and each entry contains `kind`, `offset`, and `message`. Offsets are zero-based UTF-16 positions in the original decoded source. They point to the first affected source unit or the position of an insertion. Diagnostics arrive in detection order. A comment between a trailing comma and the closing bracket, for example, is reported before the comma.

```js
import assert from 'node:assert/strict';
import { createParser } from 'jsonmend';

const parser = createParser({ mode: 'repair', literalPolicy: 'string' });
parser.write('Answer: {status: ');
parser.write("['ready', None,]");

// After the prose, quote status and ready, preserve None as text, and
// remove the final comma. The open brace needs a closer after unit 32.
const result = parser.end();
assert.deepEqual(result.value, { status: ['ready', 'None'] });
assert.equal(result.truncated, true);
assert.deepEqual(
  result.diagnostics.map(({ kind, offset }) => [kind, offset]),
  [
    ['prose', 0],
    ['unquoted-key', 9],
    ['quotes', 18],
    ['literal', 27],
    ['trailing-comma', 31],
    ['truncated', 33],
  ],
);
```

## Framing and events

Single-value framing is the default. Use `framing: 'concatenated'` or `framing: 'ndjson'` to return an array of records in `value`. A single fenced payload can contain several records with concatenated framing. Comments can separate records. An LF or CRLF always ends an NDJSON record. A string or block comment that crosses that boundary is a syntax error. An incomplete final record without a newline can be closed at EOF.

Single and concatenated repair select the payload at `end()` so the first eligible Markdown fence can take precedence over earlier prose. They buffer the decoded source up to `maxTotalSize`. NDJSON repair buffers one physical line at a time and parses it as soon as its LF arrives. In both cases, input size and UTF-8 are checked during `write()`. Key, value and optional partial events use the same shapes as the strict parser. The `diagnostic` event carries each edit in `event.diagnostic`. A later parse failure can follow earlier diagnostics or completed framed records. Repeated calls to `end()` after success return the same result. Memory use includes the buffered source, the retained values, and one diagnostic per edit.

Fence lines can end in LF, CRLF, or CR. In concatenated repair, whitespace, EOF, comments and an adjacent value can end a top-level number. An adjacent non-JSON literal must have an exact recognized spelling and follows the selected literal policy. Commas and closing brackets or braces can delimit a number only inside a container.

The [strict parser limits and number modes](strict-json.md) also apply to repaired input. The size limit includes discarded text, and string limits apply to decoded keys and values. Number grammar and exact number modes remain available. Byte chunks must contain valid UTF-8. The parser uses ordinary own data properties for repaired keys such as `__proto__`.

## Edits and ambiguities

| Kind                | Rule and ambiguity                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prose`             | Without a fence, a recognized value at the start is treated as the payload. Otherwise the first `{` or `[` starts the candidate, after any leading comments. This opener can belong to the prose itself, and failure of that candidate ends parsing. After a complete object or array, an unfenced suffix starting with a Unicode letter outside a recognized value token is treated as prose. Such a suffix can contain text that resembles data. Prefer an explicit fence when identification matters. |
| `fence`             | The first line-delimited backtick fence labelled `json` (case-insensitive) or unlabelled takes precedence. Each delimiter has its own diagnostic. The closing line needs at least as many backticks as the opening line. Text outside that fence is ignored with a prose diagnostic for each nonblank region. Backtick lines inside comments or malformed multiline strings can be interpreted as delimiters.                                                                                            |
| `trailing-comma`    | A comma after the last array item or object member is discarded before its matching closer, or before an inferred closer at EOF. A leading or repeated comma is a syntax error.                                                                                                                                                                                                                                                                                                                          |
| `missing-comma`     | A comma can be inserted between array values or object members when the next token has a recognizable start. For example, two quoted strings or a number followed immediately by a quoted string have clear boundaries. Digits of a number stay together, fused literal words inside a container are rejected, and object keys still require a colon.                                                                                                                                                    |
| `comment`           | `//` and `#` run to the next CR, LF or end of the payload. `/* */` requires a closing delimiter. Markers inside strings are ordinary data. Outside strings a comment separates tokens and may conceal text.                                                                                                                                                                                                                                                                                              |
| `quotes`            | Single quotes and the paired smart quotes `“…”` and `‘…’` delimit strings and keys. The matching closer closes the string unless escaped. An apostrophe matching the delimiter must be escaped. A double quote inside an alternate-quoted string is ordinary data.                                                                                                                                                                                                                                       |
| `unquoted-key`      | An ASCII identifier beginning with a letter, `_` or `$` and followed by letters, digits, `_` or `$` can be a key. The rule also applies to identifiers such as `True` in key position. Unquoted string values and other bare key spellings produce syntax errors.                                                                                                                                                                                                                                        |
| `control-character` | Preserve each raw U+0000–U+001F unit literally in the string value. A raw CRLF in a string is two units. Physical NDJSON boundaries take precedence.                                                                                                                                                                                                                                                                                                                                                     |
| `invalid-escape`    | Decode standard JSON escapes and escaped string delimiters. Preserve the backslash in unknown escapes, malformed Unicode escapes and a dangling backslash. When an escape targets an alternate string delimiter, this diagnostic records the conversion. This can preserve spellings that another implementation interprets as missing or mistyped escapes.                                                                                                                                              |
| `literal`           | The policy only applies in value position to exact spellings. `normalize` maps `True` and `False` to booleans and `None`, `undefined`, `NaN` and `Infinity` to null. `string` preserves the token as a string. `reject` raises a syntax error. Signed non-finite values and arbitrary bare words are outside the policy.                                                                                                                                                                                 |
| `truncated`         | At the selected payload boundary or stream EOF, close each unfinished string, array or object in order from the inside out. Missing closing Markdown fences also mark the result truncated. The rule can only add delimiters. A missing object value, unfinished key, partial literal such as `tru`, incomplete number or unfinished block comment remains an error. A successfully closed container may still omit data lost upstream.                                                                  |

## CLI

`jsonmend --repair [--ndjson] [--partial] [file|-]` writes one normalized JSON value or one value per NDJSON record to stdout. Each edit is emitted as a JSON diagnostic line on stderr. With `--partial`, the CLI prints the final repaired snapshot for each record. Exit status is `0` for successful repairs, including truncation, `1` for input, parse or I/O failure, and `2` for invalid arguments.

Repair uses syntax heuristics. The original author's intent and data lost to truncation cannot be inferred reliably. The [differential tests and compatibility decisions](divergences.md) cover the known differences within the tested scope.
