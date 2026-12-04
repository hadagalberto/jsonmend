import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compileSchema, SchemaDefinitionError } from '../src/schema.js';
import type { JsonValue } from '../src/index.js';

interface Group {
  description: string;
  schema: unknown;
  tests: { description: string; data: JsonValue; valid: boolean }[];
}

const files = [
  'additionalProperties',
  'allOf',
  'anyOf',
  'boolean_schema',
  'const',
  'defs',
  'enum',
  'exclusiveMaximum',
  'exclusiveMinimum',
  'infinite-loop-detection',
  'items',
  'maximum',
  'maxItems',
  'maxLength',
  'minimum',
  'minItems',
  'minLength',
  'multipleOf',
  'not',
  'oneOf',
  'pattern',
  'prefixItems',
  'properties',
  'ref',
  'required',
  'type',
  // Optional files that exercise supported keywords: arbitrary-precision
  // numbers, float overflow in multipleOf, and ECMAScript regular expressions.
  'optional/bignum',
  'optional/float-overflow',
  'optional/ecmascript-regex',
  'optional/non-bmp-regex',
  ...['date-time', 'date', 'email', 'uri', 'uuid'].map(
    (format) => 'optional/format/' + format,
  ),
];

// Official draft 2020-12 suite pinned at revision 2196a531.
// https://github.com/json-schema-org/JSON-Schema-Test-Suite/tree/2196a531f341776adcf2e32601621d6db5c03c15/tests/draft2020-12
// Every group is tested.
// These groups require another keyword or reference scope, so their expected
// behavior in jsonmend is a configuration error before instance validation.
const outsideSubset = new Map([
  [
    'additionalProperties being false does not allow other properties',
    'patternProperties',
  ],
  ['non-ASCII pattern with additionalProperties', 'patternProperties'],
  ['additionalProperties with propertyNames', 'propertyNames'],
  ['dependentSchemas with additionalProperties', 'dependentSchemas'],
  ['validate definition against metaschema', '$ref'],
  [
    "collect annotations inside a 'not', even if collection is disabled",
    '$comment',
  ],
  [
    'properties, patternProperties, additionalProperties interaction',
    'patternProperties',
  ],
  ['remote ref, containing refs itself', '$ref'],
  ['Recursive references between schemas', '$id'],
  ['ref creates new scope when adjacent to keywords', 'unevaluatedProperties'],
  ['refs with relative uris and defs', '$id'],
  ['relative refs with absolute uris and defs', '$id'],
  [
    '$id must be resolved against nearest parent, not just immediate parent',
    '$id',
  ],
  ['order of evaluation: $id and $ref', '$comment'],
  ['order of evaluation: $id and $anchor and $ref', '$comment'],
  ['order of evaluation: $id and $ref on nested schema', '$comment'],
  ['simple URN base URI with $ref via the URN', '$comment'],
  ['simple URN base URI with JSON pointer', '$comment'],
  ['URN base URI with NSS', '$comment'],
  ['URN base URI with r-component', '$comment'],
  ['URN base URI with q-component', '$comment'],
  ['URN base URI with URN and JSON pointer ref', '$id'],
  ['URN base URI with URN and anchor ref', '$id'],
  ['URN ref with nested pointer ref', '$ref'],
  ['ref to if', '$ref'],
  ['ref to then', '$ref'],
  ['ref to else', '$ref'],
  ['ref with absolute-path-reference', '$id'],
  ['$id with file URI still resolves pointers - *nix', '$id'],
  ['$id with file URI still resolves pointers - windows', '$id'],
  [
    'patterns always use unicode semantics with patternProperties',
    'patternProperties',
  ],
  [
    '\\w in patternProperties matches [A-Za-z0-9_], not unicode letters',
    'patternProperties',
  ],
  ['patternProperties with ASCII ranges', 'patternProperties'],
  [
    '\\d in patternProperties matches [0-9], not unicode digits',
    'patternProperties',
  ],
  ['patternProperties with non-ASCII digits', 'patternProperties'],
  [
    'Proper UTF-16 surrogate pair handling: patternProperties',
    'patternProperties',
  ],
]);

for (const file of files) {
  const path = new URL(
    './fixtures/JSON-Schema-Test-Suite/tests/draft2020-12/' + file + '.json',
    import.meta.url,
  );
  const groups = JSON.parse(readFileSync(path, 'utf8')) as Group[];
  describe(file, () => {
    for (const { description, schema, tests } of groups) {
      const keyword = outsideSubset.get(description);
      if (keyword) {
        it(description + ' rejects the unsupported schema', () => {
          expect(() => compileSchema(schema)).toThrow(SchemaDefinitionError);
          expect(() => compileSchema(schema)).toThrow(
            expect.objectContaining({ keyword }),
          );
        });
      } else {
        it.each(tests)(description + ' / $description', ({ data, valid }) => {
          expect(compileSchema(schema).validate(data).valid).toBe(valid);
        });
      }
    }
  });
}
