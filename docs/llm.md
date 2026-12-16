# Tool-call argument streams

Import `createToolCallAccumulator(provider, options?)` from `jsonmend/llm`. Create one accumulator per response or message and pass it decoded events in receive order. The adapters use ordinary JavaScript objects and need no provider SDK.

| Provider           | Source of argument fragments                                                         | Call identity                                                                              |
| ------------------ | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| `openai-chat`      | `choices[].delta.tool_calls[].function.arguments`                                    | `choiceIndex` and tool `index`, with `id` and `name` when supplied                         |
| `openai-responses` | `response.function_call_arguments.delta`                                             | Item `id` from `item_id`, with output `index`, function `callId`, and `name` when supplied |
| `anthropic`        | `content_block_delta` with `delta.type: 'input_json_delta'` and `delta.partial_json` | Content block `index`, with `id` and `name` from `content_block_start`                     |

[Chat Completions streaming chunks](https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events) · [Responses streaming events](https://developers.openai.com/api/reference/resources/responses/streaming-events) · [Anthropic Messages streaming](https://platform.claude.com/docs/en/build-with-claude/streaming#input-json-delta)

`write(event)` returns the latest [partial snapshot](strict-json.md#events) per argument fragment that advanced the parser to a grammar boundary. A fragment inside an open string or number can leave the snapshot unchanged. Empty fragments and unrelated events produce no update. Responses final argument copies are used as a fallback for calls without argument text. Anthropic starts tool blocks with an input object, which the streaming reference shows empty. A stopped block with no argument text resolves to that start input, as the official TypeScript SDK does. Its numbers were already decoded by the caller, so exact number modes cannot restore their spelling.

`end()` returns results in order of first appearance. A result contains identity fields and either a parsed object in `value` or a `JsonParseError` in `error`. Error coordinates refer to the individual argument stream. A malformed call cannot invalidate a neighboring call. Repeated calls to `end()` return the same array. Calling `write()` afterward throws a `TypeError`.

```js
import assert from 'node:assert/strict';
import { createToolCallAccumulator } from 'jsonmend/llm';

const calls = createToolCallAccumulator('openai-responses');
const first = calls.write({
  type: 'response.function_call_arguments.delta',
  item_id: 'item-example',
  output_index: 0,
  sequence_number: 1,
  delta: '{"tiles":[3,',
});
// The comma has ended the first array item. The array is still open.
assert.deepEqual(first[0].snapshot.value, { tiles: [3] });

calls.write({
  type: 'response.function_call_arguments.delta',
  item_id: 'item-example',
  output_index: 0,
  sequence_number: 2,
  delta: '5]}',
});
// Joining the fragments produces the JSON text {"tiles":[3,5]}.
assert.deepEqual(calls.end(), [
  { index: 0, id: 'item-example', value: { tiles: [3, 5] } },
]);
```

`maxCalls` defaults to 128 and counts all distinct calls seen by the accumulator. An event introducing a call over the limit throws `RangeError`. Argument text is subject to the [strict parser limits](strict-json.md) per call, with the same numeric options.

## Known limitations

The helper consumes decoded provider events. Transport framing, replay detection, event ordering and stream completion are the caller's responsibility. It checks JSON syntax and the top-level object shape. Validate the finished stream and the selected tool's schema before using arguments. The limits cover tracked calls and parsed argument text. Applications processing raw streams need their own limits on event sizes and metadata.
