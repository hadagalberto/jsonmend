# Strict parser

`createParser(options?)` returns a synchronous parser that reads one JSON text by default. Call `write(chunk)` with strings or UTF-8 byte arrays and call `end()` to validate and return the result. Text may split between UTF-16 surrogate units. Byte chunks may split anywhere. A nonempty string chunk can follow byte chunks at a UTF-8 character boundary.

A `JsonParseError` has a `code`, a zero-based UTF-16 `offset`, and one-based `line` and `column`. CR, LF, and CRLF each end a line. For an invalid or truncated UTF-8 sequence, the location denotes the start of the sequence in the decoded source. An unexpected end of JSON points just after the last source unit. The first parse error is emitted once and is thrown on later calls. After a successful `end()`, a repeated `end()` returns the same result.

| Option            |   Default | Counts                                                                                     |
| ----------------- | --------: | ------------------------------------------------------------------------------------------ |
| `maxDepth`        |       512 | Open arrays and objects. Zero permits top-level scalars.                                   |
| `maxStringLength` | 1,048,576 | Decoded UTF-16 units per string or key.                                                    |
| `maxNumberLength` |     1,024 | Source characters per number, including sign, fraction, and exponent.                      |
| `maxTotalSize`    | 8,388,608 | Bytes in byte chunks plus UTF-16 units in string chunks, including whitespace and any BOM. |

When a limit is exceeded, parsing stops with `MAX_DEPTH`, `MAX_STRING_LENGTH`, `MAX_NUMBER_LENGTH`, or `MAX_TOTAL_SIZE`. The other error codes are `SYNTAX` and `INVALID_UTF8`.

The default `numberMode: 'number'` has JavaScript number semantics, including rounding, negative zero, and overflow to infinity. `numberMode: 'string'` returns every number token as its exact source text. `numberMode: 'bigint'` converts plain integer tokens to BigInt, so negative zero becomes `0n`. It returns fractions and exponent forms as source strings.

Duplicate object names use the last value. Keys such as `__proto__` are own data properties. Parsed objects and arrays are frozen. Applications that merge parsed values into other objects are responsible for how the merge handles special keys.

## Events

Provide `onEvent(event)` for synchronous notifications. A `key` event includes a decoded member name and a JSON Pointer `path`. In single-value framing, a `value` event fires after successful `end()`, when trailing data can no longer invalidate the result. The other framing modes emit a `value` event at each record boundary. An `error` event contains the parse error. Calling `write()` or `end()` inside an event handler throws a TypeError. An uncaught handler exception aborts parsing.

Set `partial: 'snapshot'` or `partial: 'patch'` to also receive `partial` events when a value starts or completes. Both modes include the path and its status. Snapshots expose `value`, `completed`, and `inProgress` as lazy properties. Open containers appear as soon as they start. Scalars appear when complete. Open keys are reported through their containing object's path until the key is complete. A pending scalar for a duplicate name can temporarily share its path with the preceding completed value.

Snapshot capture shares completed subtrees and records the revision of open containers. Reading a snapshot can traverse its open member history, and enumerating paths traverses the requested nodes. Patch mode emits only the changed value with an RFC 6901 pointer and an RFC 6902-style `add` or `replace` operation. Status changes that leave the value unchanged have an empty operations array. A container that starts is added as a new, unfrozen empty array or object owned by the caller, so appliers that insert values by reference can fill it with later operations. Patch values may include JavaScript BigInts or infinities depending on number mode, which cannot be serialized faithfully as ordinary JSON Patch documents.

```js
import assert from 'node:assert/strict';
import { createParser } from 'jsonmend';

const changes = [];
const parser = createParser({
  partial: 'patch',
  onEvent(event) {
    if (event.type === 'partial') changes.push(...event.operations);
  },
});
parser.write('{"ready":');
parser.write('true}');
assert.deepEqual(parser.end(), { ready: true });
// The empty pointer targets the root. The second add creates its ready member.
// https://www.rfc-editor.org/rfc/rfc6901.html#section-5
// https://www.rfc-editor.org/rfc/rfc6902.html#section-4.1
assert.deepEqual(changes, [
  { op: 'add', path: '', value: {} },
  { op: 'add', path: '/ready', value: true },
]);
```

## Framing

Set `framing: 'ndjson'` for [NDJSON](https://github.com/ndjson/ndjson-spec). Each record occupies one line. The parser accepts LF and CRLF, ignores empty and whitespace-only lines, and accepts a final record at EOF without a newline. A bare CR, a multiline JSON value, or a second value on one line produces a syntax error.

Set `framing: 'concatenated'` for adjacent or whitespace-separated JSON values. The parser emits strings, literals, and containers when they close. A number ends at whitespace, EOF, or an adjacent value beginning with `{`, `[`, `"`, `-`, `t`, `f`, or `n`. For example, `12-3` yields the numbers 12 and -3, `123` yields one number, and `01` is invalid. Concatenated input requires at least one value.

Both modes emit a `value` event for every validated record and retain those values in the frozen array returned by `end()`. A syntax error in a later record leaves earlier `value` events valid. Partial and key paths are relative to the current record. Initialize a fresh patch target after each `value` event. Positions and `maxTotalSize` apply to the entire stream.

```js
import assert from 'node:assert/strict';
import { createParser } from 'jsonmend';

const parser = createParser({ framing: 'ndjson' });
parser.write('{"ready":true}\r');
parser.write('\n[1,2]\n');

// NDJSON treats CRLF and LF as record delimiters.
// https://github.com/ndjson/ndjson-spec#32-parsing
assert.deepEqual(parser.end(), [{ ready: true }, [1, 2]]);
```

## Extracting a payload

`extractJson(text, options?)` accepts a full string and returns one JSON value. It selects the first line-delimited backtick fence with the `json` label (case-insensitive) or with no label. Fence lines can end in LF, CRLF, or CR. A fence starts with at least three backticks and closes with a line containing at least as many backticks. The selected fence must close and contain a single strict JSON value.

In unfenced text, standalone scalars are supported. The first opening brace or bracket in prose starts the selected object or array, and extraction stops at the matching close. A source that starts and ends with double quotes after trimming JSON whitespace is treated as a standalone quoted value, allowing brackets within the string.

The helper uses these rules even when a bracket belongs to prose or an earlier fenced block contains an example. An invalid selected candidate raises `JsonParseError` even if a later candidate would parse. Use a single JSON fence when the answer contains several candidates or a scalar mixed with prose. Pass the same parsing limits and `numberMode` as for `createParser`. `maxTotalSize` covers the entire input, including prose and fences, and error coordinates refer to the original string.

## Work bound

Input is consumed once, and a number delimiter also enters the surrounding grammar. Each token unit is stored and copied at most once, each input byte goes through bounded decoder state, and each container is opened and closed once. The operation counter covers decoding, grammar transitions, token accumulation and copying, member insertion, closing containers, and event creation. With a compiled schema and an event listener, it also counts streaming prefix checks, whose work per event is bounded by the schema size and does not grow with nesting depth. Tests bound the counter for inputs that grow in length, width and depth. Because the counter is maintained by the implementation, a second test measures work independently: it wraps the built-in string, array, iterator, regular-expression and object operations, charges each call for the elements it reads or produces, and requires a flat cost per input unit as single-unit chunks grow from 1 KiB to 16 KiB in strict, snapshot, patch, schema and repair modes. The parser does not recursively descend through the JavaScript call stack.

The linear bound covers parser work for fixed limits. It excludes event consumer work, optional rendering of snapshots and pointer strings, application-supplied schema regular expressions, and the JavaScript engine's native number conversion costs when the number length limit is raised. Use exact string mode if you need to preserve numeric spelling and avoid native numeric conversion. Repeatedly reading or serializing growing snapshots can produce quadratic output. The core ESM entry point includes repair mode and optional schema hooks. The build enforces an 8 KiB gzip budget across that entry point and its shared imports. Schema compilation and validation are available from the separate schema entry point. See the [benchmark results](benchmarks.md) for the measured bundle size and throughput.

## CLI

`jsonmend [--repair] [--schema s.json] [--ndjson] [--partial] [file|-]` reads UTF-8 from a file or, when omitted or specified as `-`, standard input. By default it writes one normalized JSON line after successful validation. With `--ndjson`, it writes each validated record as one JSON line. With `--partial`, it writes snapshot JSON lines for records completed within a chunk and the latest pending update in each chunk or at EOF. Partial lines may precede a parse error.

Use `--repair` to apply the [documented repair rules](repair.md) and emit one JSON diagnostic per edit on stderr.

Use `--schema s.json` to load one strict UTF-8 JSON schema from a file using the [supported draft 2020-12 subset](schemas.md). The CLI validates each record after parsing or repair. NDJSON records already written remain on stdout if a later record fails. In partial mode, snapshots of an unfinished record are previews and can precede a validation failure.

| Exit status | Meaning                                                                              |
| ----------: | ------------------------------------------------------------------------------------ |
|           0 | Success or `--help`                                                                  |
|           1 | Input syntax, UTF-8, or limit error, invalid schema, schema mismatch, or I/O failure |
|           2 | Incorrect arguments                                                                  |

The CLI uses JavaScript number normalization. In particular, decimal spellings can change and values that overflow to infinity serialize as `null`.

## JSONTestSuite decisions

Fixtures are vendored byte for byte with their MIT license from [JSONTestSuite at 1ef36fa01286573e846ac449e8683f8833c5b26a](https://github.com/nst/JSONTestSuite/tree/1ef36fa01286573e846ac449e8683f8833c5b26a/test_parsing). RFC 8259 §6 permits number range and precision limits, §7 allows escaped UTF-16 code units, §8.1 specifies UTF-8 and permits ignoring one initial BOM, and §9 permits depth limits. RFC 3629 §4 gives the valid UTF-8 byte ranges.

| Fixture                                               | Decision | Reason                                                                          |
| ----------------------------------------------------- | -------- | ------------------------------------------------------------------------------- |
| `i_number_double_huge_neg_exp.json`                   | Accept   | Valid exponent form. Native conversion can underflow.                           |
| `i_number_huge_exp.json`                              | Accept   | Valid exponent form. Native conversion can overflow.                            |
| `i_number_neg_int_huge_exp.json`                      | Accept   | Valid negative exponent-form number. Native conversion can overflow.            |
| `i_number_pos_double_huge_exp.json`                   | Accept   | Valid positive exponent-form number. Native conversion can overflow.            |
| `i_number_real_neg_overflow.json`                     | Accept   | Native conversion returns negative infinity.                                    |
| `i_number_real_pos_overflow.json`                     | Accept   | Native conversion returns positive infinity.                                    |
| `i_number_real_underflow.json`                        | Accept   | Native conversion underflows to zero.                                           |
| `i_number_too_big_neg_int.json`                       | Accept   | Valid integer. Native conversion rounds outside the safe range.                 |
| `i_number_too_big_pos_int.json`                       | Accept   | Valid integer. Native conversion rounds outside the safe range.                 |
| `i_number_very_big_negative_int.json`                 | Accept   | Valid integer that exceeds native integer precision.                            |
| `i_object_key_lone_2nd_surrogate.json`                | Accept   | The JSON grammar allows these escaped UTF-16 units, which JavaScript preserves. |
| `i_string_1st_surrogate_but_2nd_missing.json`         | Accept   | The JSON grammar allows these escaped UTF-16 units, which JavaScript preserves. |
| `i_string_1st_valid_surrogate_2nd_invalid.json`       | Accept   | The JSON grammar allows these escaped UTF-16 units, which JavaScript preserves. |
| `i_string_incomplete_surrogate_and_escape_valid.json` | Accept   | The JSON grammar allows these escaped UTF-16 units, which JavaScript preserves. |
| `i_string_incomplete_surrogate_pair.json`             | Accept   | The JSON grammar allows these escaped UTF-16 units, which JavaScript preserves. |
| `i_string_incomplete_surrogates_escape_valid.json`    | Accept   | The JSON grammar allows these escaped UTF-16 units, which JavaScript preserves. |
| `i_string_invalid_lonely_surrogate.json`              | Accept   | The JSON grammar allows these escaped UTF-16 units, which JavaScript preserves. |
| `i_string_invalid_surrogate.json`                     | Accept   | The JSON grammar allows these escaped UTF-16 units, which JavaScript preserves. |
| `i_string_invalid_utf-8.json`                         | Reject   | The byte stream contains malformed UTF-8.                                       |
| `i_string_inverted_surrogates_U+1D11E.json`           | Accept   | The JSON grammar allows these escaped UTF-16 units, which JavaScript preserves. |
| `i_string_iso_latin_1.json`                           | Reject   | The Latin-1 byte sequence is invalid UTF-8.                                     |
| `i_string_lone_second_surrogate.json`                 | Accept   | The JSON grammar allows these escaped UTF-16 units, which JavaScript preserves. |
| `i_string_lone_utf8_continuation_byte.json`           | Reject   | A continuation byte requires a preceding lead byte.                             |
| `i_string_not_in_unicode_range.json`                  | Reject   | The encoded value exceeds U+10FFFF.                                             |
| `i_string_overlong_sequence_2_bytes.json`             | Reject   | UTF-8 requires the shortest encoding.                                           |
| `i_string_overlong_sequence_6_bytes.json`             | Reject   | UTF-8 permits at most four bytes per character.                                 |
| `i_string_overlong_sequence_6_bytes_null.json`        | Reject   | A six-byte encoding of NUL is invalid.                                          |
| `i_string_truncated-utf-8.json`                       | Reject   | The sequence lacks required continuation bytes.                                 |
| `i_string_UTF-16LE_with_BOM.json`                     | Reject   | UTF-16LE and its BOM are invalid as UTF-8 JSON input.                           |
| `i_string_UTF-8_invalid_sequence.json`                | Reject   | The sequence violates UTF-8 continuation rules.                                 |
| `i_string_utf16BE_no_BOM.json`                        | Reject   | UTF-16BE is not the UTF-8 input encoding.                                       |
| `i_string_utf16LE_no_BOM.json`                        | Reject   | UTF-16LE is not the UTF-8 input encoding.                                       |
| `i_string_UTF8_surrogate_U+D800.json`                 | Reject   | A raw UTF-8 sequence cannot encode a surrogate.                                 |
| `i_structure_500_nested_arrays.json`                  | Accept   | 500 containers fit within the default depth limit of 512.                       |
| `i_structure_UTF-8_BOM_empty_object.json`             | Accept   | One initial UTF-8 BOM is ignored.                                               |
