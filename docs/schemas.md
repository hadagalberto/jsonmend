# Schemas

Import the built-in validator from `jsonmend/schema`. Compile a schema once and reuse it for standalone validation or across parser instances. Compilation rejects malformed keyword arguments and unsupported keywords, including in branches or definitions that would never be evaluated. `SchemaDefinitionError` identifies the keyword and its location as a JSON Pointer.

```js
import assert from 'node:assert/strict';
import { compileSchema, SchemaDefinitionError } from 'jsonmend/schema';

const schema = compileSchema({
  type: 'object',
  required: ['count'],
  properties: { count: { type: 'integer', minimum: 1 } },
  additionalProperties: false,
});
// The minimum is inclusive, so 2 satisfies it and 0 does not.
// https://json-schema.org/draft/2020-12/json-schema-validation#section-6.2.4
assert.equal(schema.validate({ count: 2 }).valid, true);
const invalid = schema.validate({ count: 0 });
assert.equal(invalid.valid, false);
assert.equal(invalid.issue.path, '/count');
assert.throws(() => compileSchema({ minProperties: 1 }), SchemaDefinitionError);
```

## Draft 2020-12 subset

- Boolean schemas and `type` (one type or an array of distinct types), `enum`, and `const`.
- `properties`, `required`, and `additionalProperties`.
- `items`, `prefixItems`, `minItems`, and `maxItems`.
- `minLength`, `maxLength`, and `pattern`. Length counts Unicode code points. Patterns use ECMAScript Unicode regular expressions and can match any substring.
- `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, and `multipleOf`. Divisibility uses integer arithmetic on the decimal representations of JavaScript numbers.
- `anyOf`, `oneOf`, `allOf`, and `not`.
- `$defs` and `$ref`. References resolve within the compiled document using URI-fragment JSON Pointers, including `#` for the root. Recursive references must descend into a child instance. The optional root `$schema` must be `https://json-schema.org/draft/2020-12/schema`.
- `format` is a string assertion. Supported names are listed below.
- The annotations `title`, `description`, `$comment`, `default`, `examples`, `deprecated`, `readOnly`, and `writeOnly`. Compilation checks their argument types (strings, booleans, an array for `examples`) and validation ignores them, as draft 2020-12 specifies ([validation section 9](https://json-schema.org/draft/2020-12/json-schema-validation#section-9); [core section 8.3](https://json-schema.org/draft/2020-12/json-schema-core#section-8.3) for `$comment`). Tool schemas written for LLM APIs usually carry `description`, so they compile unchanged.

The tests vendor the relevant draft 2020-12 files from the [official JSON Schema Test Suite at revision 2196a531](https://github.com/json-schema-org/JSON-Schema-Test-Suite/tree/2196a531f341776adcf2e32601621d6db5c03c15/tests/draft2020-12). They use the upstream expected validity values, including the optional cases for each format, big numbers, float overflow, and ECMAScript regular expressions, and assert compilation errors for groups that require unsupported keywords or reference scopes.

| Format      | Accepted syntax                                                                                                                                                                                                                                                                            |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `date`      | RFC 3339 full date. Checks Gregorian month lengths and leap years.                                                                                                                                                                                                                         |
| `date-time` | RFC 3339 date and time with a UTC offset or `Z`. Accepts lowercase `t` and `z`, fractions of a second, and published positive leap seconds through December 2016, including their offset equivalents. Future leap seconds require a table update.                                          |
| `email`     | ASCII SMTP mailbox syntax with dot-atom or quoted local parts, DNS-style labels, and IPv4 or IPv6 address literals. Applies the SMTP length limits and requires IPv4 octets without leading zeros. General address literals and internationalized mailbox syntax are outside this profile. |
| `uri`       | RFC 3986 generic URI syntax with a scheme. Checks percent escapes, authority syntax, and IP literals. Scheme-specific rules and reachability are outside this check.                                                                                                                       |
| `uuid`      | The hyphenated 8-4-4-4-12 hexadecimal form, case insensitive. Accepts all version and variant bit patterns.                                                                                                                                                                                |

## Streaming

With a compiled schema, `createParser` validates each record before committing it. A failure throws `SchemaValidationError` with code `SCHEMA` and emits an `error` event when a listener is present. The error carries an instance issue with a JSON Pointer, a keyword, and a message. With NDJSON or concatenated framing, previously committed records have already produced their own `value` events.

```js
import assert from 'node:assert/strict';
import { createParser } from 'jsonmend';
import { compileSchema, SchemaValidationError } from 'jsonmend/schema';

const events = [];
const parser = createParser({
  schema: compileSchema({ enum: ['open', 'closed'] }),
  onEvent: (event) => events.push(event.type),
});

parser.write('"x');
// Neither allowed enum string starts with x, so no suffix can satisfy enum.
assert.deepEqual(events, ['doomed']);
parser.write('"');
assert.throws(() => parser.end(), SchemaValidationError);
assert.deepEqual(events, ['doomed', 'error']);
```

A `doomed` event reports that no continuation can satisfy the schema for the current record. It fires once per rejected record. Applications can stop reading at that point. The parser can continue reading and report the regular syntax or schema error at the record boundary. Prefix checks run with an event listener, regardless of the partial snapshot setting.

The checks cover incompatible token types, overlong strings and arrays, impossible string enum or const prefixes, forbidden object keys, completed values in irrevocable array positions, and closed root values. Object members can be replaced by duplicate keys until the object closes. Numbers can change type or magnitude with another digit, a fraction, or an exponent, so numeric constraints are checked when their tokens finish. Each rule that applies at an instance location is ruled out at most once, and the consequence propagates to the enclosing rules, so checks cost a bounded amount of work per input event regardless of nesting depth. A completed container that passed a rule is not validated against that rule again when an enclosing array closes. A viable prefix gives no guarantee of a valid completion. Pattern matching, negation, branch interactions, and other constraints may need the complete value. Repair mode checks repaired records at commit time because edits can change which input belongs to the record.

## Coercion

Opt in with `schema.validate(value, { coerce: true })` or `createParser({ schema, coerce: true })`. Coercion converts a string to a number when an applicable `type` admits numbers or integers and excludes strings. It follows object and array schemas, local references, and `allOf`. It preserves valid inputs and avoids guessing branches of `anyOf`, `oneOf`, or `not`. It accepts JSON numeric syntax, requires an exact decimal round trip and rejects unsafe integers. All final constraints still apply. The input stays untouched, and diagnostics are committed only after successful validation.

```js
import assert from 'node:assert/strict';
import { createParser } from 'jsonmend';
import { compileSchema } from 'jsonmend/schema';

const diagnostics = [];
const parser = createParser({
  schema: compileSchema({ type: 'integer', minimum: 1 }),
  coerce: true,
  onEvent(event) {
    if (event.type === 'coercion') diagnostics.push(event.diagnostic);
  },
});
parser.write('"42"');
// The decimal string 42 has an exact, safe JavaScript integer representation.
assert.equal(parser.end(), 42);
assert.equal(diagnostics.length, 1);
assert.equal(diagnostics[0].from, '42');
assert.equal(diagnostics[0].to, 42);
```

Diagnostics identify the changed value by path and include its original and converted values. Parser diagnostics also include the UTF-16 offset at the record boundary and a message. Repair results include successful coercions alongside repair diagnostics. Partial snapshots describe the parsed input before coercion. Streaming checks defer string constraints that could be affected by conversion.

## Standard Schema

Use `validateStandard(schema, parser.end())` with any [Standard Schema v1](https://standardschema.dev/) implementation. Await the result to support async refinements and transformations. The result carries either the vendor's transformed value or its issues with their original paths. Zod and Valibot are exercised in the test suite as development dependencies.

```js
import assert from 'node:assert/strict';
import { createParser } from 'jsonmend';
import { validateStandard } from 'jsonmend/schema';
import { z } from 'zod';

const schema = z.object({ count: z.string().regex(/^\d+$/).transform(Number) });
const parser = createParser();
parser.write('{"count":"42"}');
// The ASCII digits match the pattern, and Number converts them to the integer 42.
assert.deepEqual(await validateStandard(schema, parser.end()), {
  value: { count: 42 },
});
```

## Known limitations

Use plain, acyclic JSON data for schema definitions and standalone instances. Create schema objects in the same JavaScript realm as the compiler, or use null-prototype objects. The built-in validator works with finite JavaScript numbers. It rejects overflow to infinity, including inside unconstrained properties or items. Numeric values can already have been rounded by the time validation runs. Exact number modes cannot be combined with a schema on the parser.

Schemas and Standard Schema validators are application-supplied. Custom patterns can cause regular-expression denial of service. Validation has no independent execution-time or work budget, and highly branching schemas can take substantial time. Validation, coercion, and the number check keep their own stacks, so the depth of a value is limited by memory and by `maxDepth` when parsing, not by the JavaScript call stack. Compiling a schema and comparing `const` and `enum` values still recurse over the schema's own nesting, so a deeply nested schema can exhaust the stack. Built-in formats check syntax without verifying ownership, reachability, or deliverability. Vendor-supplied validation runs in the caller's process and has the privileges of the calling application.
