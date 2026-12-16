import { createParser, JsonParseError } from './index.js';
import type {
  JsonValue,
  Parser,
  ParserOptions,
  PartialSnapshot,
} from './index.js';

export type ToolCallProvider = 'openai-chat' | 'openai-responses' | 'anthropic';

export interface ToolCallOptions extends Pick<
  ParserOptions,
  | 'maxDepth'
  | 'maxStringLength'
  | 'maxNumberLength'
  | 'maxTotalSize'
  | 'numberMode'
> {
  readonly maxCalls?: number;
}

export interface ToolCallIdentity {
  readonly index: number;
  readonly choiceIndex?: number;
  readonly id?: string;
  readonly callId?: string;
  readonly name?: string;
}

export interface ToolCallPartial extends ToolCallIdentity {
  readonly snapshot: PartialSnapshot;
}

export type ToolCallResult = ToolCallIdentity &
  (
    | { readonly value: Readonly<Record<string, JsonValue>> }
    | { readonly error: JsonParseError }
  );

export interface ToolCallAccumulator {
  write(event: unknown): readonly ToolCallPartial[];
  end(): readonly ToolCallResult[];
}

type Fields = Readonly<Record<string, unknown>>;

function record(value: unknown): Fields | undefined {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as Fields;
  }
  return undefined;
}

function index(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return value;
  }
  return undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

interface Delta {
  readonly key: string;
  readonly identity: ToolCallIdentity;
  readonly text?: string | undefined;
  readonly fallback?: boolean;
  readonly startInput?: string | undefined;
}

function* chat(chunk: Fields): Iterable<Delta> {
  if (!Array.isArray(chunk.choices)) return;
  for (const rawChoice of chunk.choices) {
    const choice = record(rawChoice);
    const choiceIndex = index(choice?.index);
    const calls = record(choice?.delta)?.tool_calls;
    if (choiceIndex === undefined || !Array.isArray(calls)) continue;
    for (const rawCall of calls) {
      const call = record(rawCall);
      if (!call || (call.type !== undefined && call.type !== 'function'))
        continue;
      const fn = record(call.function);
      const toolIndex = index(call.index);
      if (toolIndex === undefined || (!fn && call.type !== 'function'))
        continue;
      yield {
        key: String(choiceIndex) + '/' + String(toolIndex),
        identity: {
          index: toolIndex,
          choiceIndex,
          ...identity(call.id, fn?.name),
        },
        text: text(fn?.arguments),
      };
    }
  }
}

function* responses(event: Fields): Iterable<Delta> {
  const outputIndex = index(event.output_index);
  if (outputIndex === undefined) return;
  switch (event.type) {
    case 'response.function_call_arguments.delta':
    case 'response.function_call_arguments.done': {
      const id = text(event.item_id);
      if (id === undefined) return;
      const done = event.type === 'response.function_call_arguments.done';
      yield {
        key: id,
        identity: { index: outputIndex, id },
        text: text(done ? event.arguments : event.delta),
        fallback: done,
      };
      break;
    }
    case 'response.output_item.added':
    case 'response.output_item.done': {
      const item = record(event.item);
      if (item?.type !== 'function_call' || typeof item.id !== 'string') return;
      const callId = text(item.call_id);
      yield {
        key: item.id,
        identity: {
          index: outputIndex,
          ...identity(item.id, item.name),
          ...(callId === undefined ? {} : { callId }),
        },
        text: text(item.arguments),
        fallback: event.type === 'response.output_item.done',
      };
      break;
    }
  }
}

function identity(
  rawId: unknown,
  rawName: unknown,
): Omit<ToolCallIdentity, 'index' | 'choiceIndex' | 'callId'> {
  const id = text(rawId);
  const name = text(rawName);
  return {
    ...(id === undefined ? {} : { id }),
    ...(name === undefined ? {} : { name }),
  };
}

// A start input that cannot be serialized (for example a cyclic object) is
// treated like a missing one, so the call reports an incomplete stream.
function serialize(input: Fields): string | undefined {
  try {
    return JSON.stringify(input);
  } catch {
    return undefined;
  }
}

function* anthropic(event: Fields): Iterable<Delta> {
  const blockIndex = index(event.index);
  if (blockIndex === undefined) return;
  const key = String(blockIndex);
  switch (event.type) {
    case 'content_block_start': {
      const block = record(event.content_block);
      if (block?.type !== 'tool_use' && block?.type !== 'server_tool_use')
        return;
      const input = record(block.input);
      yield {
        key,
        identity: { index: blockIndex, ...identity(block.id, block.name) },
        startInput: input === undefined ? undefined : serialize(input),
      };
      break;
    }
    case 'content_block_delta': {
      const delta = record(event.delta);
      if (delta?.type === 'input_json_delta') {
        yield {
          key,
          identity: { index: blockIndex },
          text: text(delta.partial_json),
        };
      }
      break;
    }
  }
}

class Call {
  private readonly parser: Parser;
  private snapshot: PartialSnapshot | undefined;
  private error: JsonParseError | undefined;
  private hasText = false;
  private startInput: string | undefined;
  identity: ToolCallIdentity;

  constructor(identity: ToolCallIdentity, options: ToolCallOptions) {
    this.identity = identity;
    this.parser = createParser({
      ...options,
      mode: 'strict',
      framing: 'single',
      partial: 'snapshot',
      onEvent: (event) => {
        if (event.type === 'partial' && event.mode === 'snapshot')
          this.snapshot = event.snapshot;
      },
    });
  }

  write(delta: Delta): ToolCallPartial | undefined {
    this.identity = { ...this.identity, ...delta.identity };
    if (delta.startInput !== undefined) this.startInput = delta.startInput;
    if (delta.fallback && this.hasText) return undefined;
    return this.append(delta.text);
  }

  stop(): ToolCallPartial | undefined {
    if (this.startInput !== undefined && !this.hasText)
      return this.append(this.startInput);
    return undefined;
  }

  private append(fragment: string | undefined): ToolCallPartial | undefined {
    if (!fragment || this.error) return undefined;
    this.hasText = true;
    const previous = this.snapshot;
    try {
      this.parser.write(fragment);
    } catch (error) {
      if (!(error instanceof JsonParseError)) throw error;
      this.error = error;
      return undefined;
    }
    if (this.snapshot && this.snapshot !== previous) {
      return { ...this.identity, snapshot: this.snapshot };
    }
    return undefined;
  }

  end(): ToolCallResult {
    if (this.error) return { ...this.identity, error: this.error };
    try {
      const value = this.parser.end();
      if (!isObject(value)) {
        throw new JsonParseError(
          'Expected a JSON object for tool arguments',
          'SYNTAX',
          0,
          1,
          1,
        );
      }
      return { ...this.identity, value };
    } catch (error) {
      if (!(error instanceof JsonParseError)) throw error;
      return { ...this.identity, error };
    }
  }
}

function isObject(
  value: JsonValue,
): value is Readonly<Record<string, JsonValue>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const adapters = new Map<ToolCallProvider, (event: Fields) => Iterable<Delta>>([
  ['openai-chat', chat],
  ['openai-responses', responses],
  ['anthropic', anthropic],
]);

export function createToolCallAccumulator(
  provider: ToolCallProvider,
  options: ToolCallOptions = {},
): ToolCallAccumulator {
  const adapt = adapters.get(provider);
  if (!adapt) throw new TypeError('Unsupported tool-call stream provider');
  const maxCalls = options.maxCalls ?? 128;
  if (!Number.isSafeInteger(maxCalls) || maxCalls < 0) {
    throw new RangeError('maxCalls must be a non-negative safe integer');
  }
  const calls = new Map<string, Call>();
  let results: readonly ToolCallResult[] | undefined;

  return {
    write(value) {
      if (results) throw new TypeError('Cannot write after end()');
      const event = record(value);
      if (!event) return [];
      if (provider === 'anthropic' && event.type === 'content_block_stop') {
        const blockIndex = index(event.index);
        if (blockIndex === undefined) return [];
        const update = calls.get(String(blockIndex))?.stop();
        return update ? [update] : [];
      }
      const updates: ToolCallPartial[] = [];
      for (const delta of adapt(event)) {
        let call = calls.get(delta.key);
        if (!call) {
          if (calls.size === maxCalls)
            throw new RangeError('Maximum tool-call count exceeded');
          call = new Call(delta.identity, options);
          calls.set(delta.key, call);
        }
        const update = call.write(delta);
        if (update) updates.push(update);
      }
      return updates;
    },
    end() {
      if (!results) {
        results = Object.freeze(
          Array.from(calls.values(), (call) => call.end()),
        );
        calls.clear();
      }
      return results;
    },
  };
}
