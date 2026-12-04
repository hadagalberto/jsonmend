import { createParser, JsonParseError } from '../dist/index.js';
import { createToolCallAccumulator } from '../dist/llm.js';
import { compileSchema, SchemaValidationError } from '../dist/schema.js';

// RFC 8259 §§5, 8.1 and the runtime's JSON.parse provide the oracle.
// https://www.rfc-editor.org/rfc/rfc8259.html
const input = '["\u{1f600}",true]';
const parser = createParser();
for (const byte of new globalThis.TextEncoder().encode(input)) {
  parser.write(Uint8Array.of(byte));
}
if (JSON.stringify(parser.end()) !== JSON.stringify(JSON.parse(input))) {
  throw new Error('Unexpected value for split UTF-8 input');
}

// RFC 8259 §5 requires a value after a comma, so [true,] is invalid.
const invalid = createParser();
try {
  invalid.write('[true,]');
  invalid.end();
  throw new Error('Parser accepted a trailing comma in strict mode');
} catch (error) {
  if (!(error instanceof JsonParseError) || error.code !== 'SYNTAX')
    throw error;
}

// false always rejects the instance under draft 2020-12 §4.3.2.
// https://json-schema.org/draft/2020-12/json-schema-core#section-4.3.2
const checked = createParser({ schema: compileSchema(false) });
checked.write('true');
try {
  checked.end();
  throw new Error('Parser accepted an instance of a false schema');
} catch (error) {
  if (!(error instanceof SchemaValidationError)) throw error;
}

// Joining the two argument fragments yields one valid, empty JSON object.
const calls = createToolCallAccumulator('openai-responses');
for (const delta of ['{', '}']) {
  calls.write({
    type: 'response.function_call_arguments.delta',
    item_id: 'item-example',
    output_index: 0,
    delta,
  });
}
const [result] = calls.end();
if (result?.id !== 'item-example' || JSON.stringify(result.value) !== '{}') {
  throw new Error('Unexpected tool-call arguments');
}
