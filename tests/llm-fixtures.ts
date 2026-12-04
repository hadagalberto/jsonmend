// Hand-written synthetic chunks using the relevant fields from the official references.
// https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events
// https://developers.openai.com/api/docs/guides/function-calling?api-mode=chat#streaming
export const chatChunks = [
  { choices: [{ index: 0, delta: { role: 'assistant', content: null } }] },
  {
    choices: [
      {
        index: 0,
        delta: {
          tool_calls: [
            {
              index: 0,
              id: 'call-a',
              type: 'function',
              function: { name: 'lookup', arguments: '' },
            },
            {
              index: 1,
              id: 'call-b',
              type: 'function',
              function: { name: 'count', arguments: '{"n":' },
            },
          ],
        },
      },
      {
        index: 1,
        delta: {
          tool_calls: [
            {
              index: 0,
              id: 'call-c',
              type: 'function',
              function: { name: 'check', arguments: '{"ok":true}' },
            },
          ],
        },
      },
    ],
  },
  {
    choices: [
      {
        index: 0,
        delta: {
          tool_calls: [
            { index: 0, function: { arguments: '{"label":"\ud83d' } },
          ],
        },
      },
    ],
  },
  {
    choices: [
      {
        index: 0,
        delta: {
          tool_calls: [
            { index: 1, function: { arguments: '2}' } },
            { index: 0, function: { arguments: '\ude80","ok":f' } },
          ],
        },
      },
    ],
  },
  {
    choices: [
      {
        index: 0,
        delta: { tool_calls: [{ index: 0, function: { arguments: 'alse}' } }] },
      },
    ],
  },
  { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
  { choices: [], usage: { completion_tokens: 24 } },
];

// https://developers.openai.com/api/reference/resources/responses/streaming-events
export const responseEvents = [
  {
    type: 'response.output_item.added',
    output_index: 1,
    sequence_number: 1,
    item: {
      type: 'function_call',
      id: 'item-a',
      call_id: 'call-a',
      name: 'route',
      arguments: '',
    },
  },
  {
    type: 'response.function_call_arguments.delta',
    output_index: 1,
    item_id: 'item-a',
    sequence_number: 2,
    delta: '{"codes":[4,',
  },
  {
    type: 'response.function_call_arguments.delta',
    output_index: 0,
    item_id: 'item-b',
    sequence_number: 3,
    delta: '{"text":"\\u00',
  },
  {
    type: 'response.output_text.delta',
    output_index: 2,
    item_id: 'item-text',
    sequence_number: 4,
    delta: 'hello',
  },
  {
    type: 'response.function_call_arguments.delta',
    output_index: 1,
    item_id: 'item-a',
    sequence_number: 5,
    delta: '9]}',
  },
  {
    type: 'response.function_call_arguments.done',
    output_index: 1,
    item_id: 'item-a',
    sequence_number: 6,
    arguments: '{"codes":[4,9]}',
  },
  {
    type: 'response.function_call_arguments.delta',
    output_index: 0,
    item_id: 'item-b',
    sequence_number: 7,
    delta: 'e9"}',
  },
  {
    type: 'response.output_item.done',
    output_index: 1,
    sequence_number: 8,
    item: {
      type: 'function_call',
      id: 'item-a',
      call_id: 'call-a',
      name: 'route',
      arguments: '{"codes":[4,9]}',
    },
  },
];

// https://platform.claude.com/docs/en/build-with-claude/streaming#input-json-delta
export const anthropicEvents = [
  {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'text', text: '' },
  },
  {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'text_delta', text: 'Checking' },
  },
  { type: 'content_block_stop', index: 0 },
  {
    type: 'content_block_start',
    index: 1,
    content_block: { type: 'tool_use', id: 'tool-a', name: 'paint', input: {} },
  },
  {
    type: 'content_block_delta',
    index: 1,
    delta: { type: 'input_json_delta', partial_json: '' },
  },
  {
    type: 'content_block_delta',
    index: 1,
    delta: { type: 'input_json_delta', partial_json: '{"colors":["amber",' },
  },
  { type: 'ping' },
  {
    type: 'content_block_delta',
    index: 1,
    delta: { type: 'input_json_delta', partial_json: '"blue"]}' },
  },
  { type: 'content_block_stop', index: 1 },
  {
    type: 'content_block_start',
    index: 2,
    content_block: { type: 'tool_use', id: 'tool-b', name: 'reset', input: {} },
  },
  { type: 'content_block_stop', index: 2 },
  { type: 'message_stop' },
];
