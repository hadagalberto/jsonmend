import { expect, it } from 'vitest';
import { createToolCallAccumulator } from '../src/llm.js';
import type { ToolCallProvider } from '../src/llm.js';
import { anthropicEvents, chatChunks, responseEvents } from './llm-fixtures.js';

it('keeps Chat Completions tool indexes local to their choice', () => {
  const accumulator = createToolCallAccumulator('openai-chat');
  const updates = chatChunks.flatMap((chunk) => accumulator.write(chunk));
  // The provider appends argument strings in order. The split UTF-16 units
  // form a single rocket and the completed label is visible before ok closes.
  expect(updates).toContainEqual({
    index: 0,
    choiceIndex: 0,
    id: 'call-a',
    name: 'lookup',
    snapshot: {
      value: { label: '🚀' },
      completed: ['/label'],
      inProgress: ['', '/ok'],
    },
  });
  expect(accumulator.end()).toEqual([
    {
      index: 0,
      choiceIndex: 0,
      id: 'call-a',
      name: 'lookup',
      value: { label: '🚀', ok: false },
    },
    { index: 1, choiceIndex: 0, id: 'call-b', name: 'count', value: { n: 2 } },
    {
      index: 0,
      choiceIndex: 1,
      id: 'call-c',
      name: 'check',
      value: { ok: true },
    },
  ]);
});

it('routes Responses by item id and keeps call id and output index available', () => {
  const accumulator = createToolCallAccumulator('openai-responses');
  const updates = responseEvents.flatMap((event) => accumulator.write(event));
  expect(updates[0]).toEqual({
    index: 1,
    id: 'item-a',
    callId: 'call-a',
    name: 'route',
    snapshot: {
      value: { codes: [4] },
      completed: ['/codes/0'],
      inProgress: ['', '/codes'],
    },
  });
  // A done event repeats the arguments. The final JSON contains one value.
  expect(accumulator.end()).toEqual([
    {
      index: 1,
      id: 'item-a',
      callId: 'call-a',
      name: 'route',
      value: { codes: [4, 9] },
    },
    { index: 0, id: 'item-b', value: { text: 'é' } },
  ]);
  expect(updates[0]?.snapshot.value).toEqual({ codes: [4] });
});

it('assembles Anthropic tool input and retains the empty input of a stopped block', () => {
  const accumulator = createToolCallAccumulator('anthropic');
  const updates = anthropicEvents.flatMap((event) => accumulator.write(event));
  expect(updates[0]).toEqual({
    index: 1,
    id: 'tool-a',
    name: 'paint',
    snapshot: {
      value: { colors: ['amber'] },
      completed: ['/colors/0'],
      inProgress: ['', '/colors'],
    },
  });
  expect(accumulator.end()).toEqual([
    {
      index: 1,
      id: 'tool-a',
      name: 'paint',
      value: { colors: ['amber', 'blue'] },
    },
    { index: 2, id: 'tool-b', name: 'reset', value: {} },
  ]);
});

it('retains RFC 8259 errors per call while accepting a neighboring call', () => {
  const accumulator = createToolCallAccumulator('openai-responses');
  for (const [item_id, delta] of [
    ['__proto__', '{"x":01}'],
    ['truncated', '{"x":'],
    ['scalar', '[1]'],
    ['constructor', '{"__proto__":{"flag":true}}'],
  ]) {
    accumulator.write({
      type: 'response.function_call_arguments.delta',
      item_id,
      output_index: 0,
      delta,
    });
  }
  const result = accumulator.end();
  expect(result).toEqual([
    {
      index: 0,
      id: '__proto__',
      error: expect.objectContaining({ code: 'SYNTAX', offset: 6 }) as unknown,
    },
    {
      index: 0,
      id: 'truncated',
      error: expect.objectContaining({ code: 'SYNTAX', offset: 5 }) as unknown,
    },
    {
      index: 0,
      id: 'scalar',
      error: expect.objectContaining({ code: 'SYNTAX', offset: 0 }) as unknown,
    },
    {
      index: 0,
      id: 'constructor',
      value: JSON.parse('{"__proto__":{"flag":true}}') as unknown,
    },
  ]);
  const last = result[3];
  expect(
    last && 'value' in last && Object.hasOwn(last.value, '__proto__'),
  ).toBe(true);
  expect(accumulator.end()).toBe(result);
  expect(() => accumulator.write(null)).toThrow(TypeError);
});

it('applies the parser size limit per call and bounds retained call count', () => {
  const accumulator = createToolCallAccumulator('anthropic', {
    maxCalls: 2,
    maxTotalSize: 3,
  });
  const write = (index: number, partial_json: string) =>
    accumulator.write({
      type: 'content_block_delta',
      index,
      delta: { type: 'input_json_delta', partial_json },
    });
  write(0, '{ ');
  write(1, '{}');
  write(0, '  }');
  write(0, 'ignored after error');
  expect(() => write(2, '{}')).toThrow(RangeError);
  expect(accumulator.end()).toEqual([
    {
      index: 0,
      error: expect.objectContaining({
        code: 'MAX_TOTAL_SIZE',
        offset: 3,
      }) as unknown,
    },
    { index: 1, value: {} },
  ]);
  expect(() =>
    createToolCallAccumulator('anthropic', { maxCalls: -1 }),
  ).toThrow(RangeError);
});

it('accepts Responses final arguments when no argument fragment was supplied', () => {
  const accumulator = createToolCallAccumulator('openai-responses');
  accumulator.write({
    type: 'response.function_call_arguments.done',
    item_id: 'item-a',
    output_index: 0,
    arguments: '{}',
    sequence_number: 1,
  });
  expect(accumulator.end()).toEqual([{ index: 0, id: 'item-a', value: {} }]);
});

it('reports an interrupted Anthropic tool start with no input as incomplete', () => {
  const accumulator = createToolCallAccumulator('anthropic');
  accumulator.write(anthropicEvents[3]);
  expect(accumulator.write({ type: 'content_block_stop', index: '1' })).toEqual(
    [],
  );
  expect(accumulator.end()).toEqual([
    {
      index: 1,
      id: 'tool-a',
      name: 'paint',
      error: expect.objectContaining({ code: 'SYNTAX', offset: 0 }) as unknown,
    },
  ]);
});

it('resolves a stopped Anthropic block without argument text to its start input', () => {
  // The official TypeScript SDK (anthropic-sdk-typescript, src/lib/MessageStream.ts)
  // copies content_block_start into its message snapshot and replaces the
  // input only when input_json_delta text arrives, so a block that streams no
  // argument text keeps the input object it started with.
  const accumulator = createToolCallAccumulator('anthropic');
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  for (const [index, input] of [
    [0, { query: 'amber', limit: 2 }],
    [1, cyclic],
  ] as const) {
    accumulator.write({
      type: 'content_block_start',
      index,
      content_block: { type: 'tool_use', id: 'tool-' + String(index), input },
    });
  }
  const stopped = accumulator.write({ type: 'content_block_stop', index: 0 });
  expect(stopped).toEqual([
    {
      index: 0,
      id: 'tool-0',
      snapshot: {
        value: { query: 'amber', limit: 2 },
        completed: ['', '/query', '/limit'],
        inProgress: [],
      },
    },
  ]);
  // JSON.stringify throws a TypeError for a cyclic structure (ECMA-262
  // SerializeJSONObject), so that input is unusable and the call stays empty.
  expect(accumulator.write({ type: 'content_block_stop', index: 1 })).toEqual(
    [],
  );
  expect(accumulator.end()).toEqual([
    { index: 0, id: 'tool-0', value: { query: 'amber', limit: 2 } },
    {
      index: 1,
      id: 'tool-1',
      error: expect.objectContaining({ code: 'SYNTAX', offset: 0 }) as unknown,
    },
  ]);
});

it('ignores unrelated events and unsupported Chat custom tools', () => {
  const accumulator = createToolCallAccumulator('openai-chat');
  for (const event of [
    null,
    { choices: {} },
    {
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: 0,
                type: 'custom',
                id: 'custom-a',
                custom: { name: 'plain_text', input: 'any text' },
              },
              { index: 0, custom: { input: 'more text' } },
              { index: -1, function: { arguments: '{}' } },
            ],
          },
        },
        { index: '0', delta: { tool_calls: [] } },
      ],
    },
  ]) {
    expect(accumulator.write(event)).toEqual([]);
  }
  expect(accumulator.end()).toEqual([]);
});

it('tracks Anthropic server tool arguments and returns only new snapshots', () => {
  // The streaming reference also shows input_json_delta for server_tool_use.
  // A string contributes no completed scalar until its closing quote arrives.
  const accumulator = createToolCallAccumulator('anthropic');
  accumulator.write({
    type: 'content_block_start',
    index: 0,
    content_block: {
      type: 'server_tool_use',
      id: 'server-a',
      name: 'catalog',
      input: {},
    },
  });
  const delta = (partial_json: string) => ({
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'input_json_delta', partial_json },
  });
  expect(accumulator.write(delta('{"query":"'))).toHaveLength(1);
  expect(accumulator.write(delta('amber'))).toEqual([]);
  expect(accumulator.write(delta('"}'))).toHaveLength(1);
  expect(accumulator.end()).toEqual([
    { index: 0, id: 'server-a', name: 'catalog', value: { query: 'amber' } },
  ]);
});

it('applies Responses item metadata and exact number options', () => {
  const accumulator = createToolCallAccumulator('openai-responses', {
    numberMode: 'string',
  });
  accumulator.write({
    type: 'response.output_item.added',
    output_index: 2,
    sequence_number: 1,
    item: { type: 'message', id: 'message-a' },
  });
  accumulator.write({
    type: 'response.function_call_arguments.delta',
    item_id: 'item-a',
    sequence_number: 2,
    delta: '{"ignored":true}',
  });
  accumulator.write({
    type: 'response.function_call_arguments.delta',
    output_index: 2,
    sequence_number: 3,
    delta: '{"ignored":true}',
  });
  accumulator.write({
    type: 'response.output_item.done',
    output_index: 2,
    sequence_number: 4,
    item: {
      type: 'function_call',
      id: 'item-a',
      name: 'lookup',
      arguments: '{"n":9007199254740993}',
    },
  });
  // 2^53 + 1 cannot be represented exactly as a JS number.
  expect(accumulator.end()).toEqual([
    {
      index: 2,
      id: 'item-a',
      name: 'lookup',
      value: { n: '9007199254740993' },
    },
  ]);
  expect(() =>
    createToolCallAccumulator('constructor' as ToolCallProvider),
  ).toThrow(TypeError);
});
