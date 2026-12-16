import { findJsonFence } from './payload.js';
import {
  isJsonWord,
  literalValues,
  openerAt,
  proseAt,
  quoteEnd,
  RepairSource,
  startsProse,
  strictWordAt,
  validEscape,
  valueStarts,
  wordAt,
} from './repair.js';
import { Container, pointer, setMember, snapshot } from './snapshot.js';
import type { Path, ViewNode } from './snapshot.js';
import type { CompiledSchema, SchemaIssue, SchemaResult } from './schema.js';
import type { Kind } from './schema-rules.js';
import type { SchemaPrefix } from './schema-prefix.js';
import { JsonParseError, SchemaValidationError } from './types.js';
import type {
  ExtractJsonOptions,
  JsonScalar,
  JsonValue,
  ParseErrorCode,
  Parser,
  ParserEvent,
  ParserFraming,
  ParserOptions,
  PatchOperation,
  RepairDiagnosticKind,
  RepairExtractOptions,
  RepairOptions,
  RepairParser,
  RepairParserEvent,
  RepairResult,
} from './types.js';

type State =
  | 'arrayStart'
  | 'arrayValue'
  | 'arrayAfter'
  | 'objectStart'
  | 'objectKey'
  | 'objectColon'
  | 'objectValue'
  | 'objectAfter';

interface Frame {
  readonly container: Container;
  readonly path: Path | undefined;
  state: State;
  key: string;
  count: number;
}

type NumberState =
  | 'minus'
  | 'zero'
  | 'integer'
  | 'dot'
  | 'fraction'
  | 'exponent'
  | 'sign'
  | 'power';

interface NumberToken {
  readonly kind: 'number';
  readonly parts: string[];
  state: NumberState;
  integer: boolean;
}

interface StringToken {
  readonly kind: 'string';
  readonly parts: string[];
  readonly key: boolean;
  mode: 'plain' | 'escape' | 'hex';
  hex: number;
  remaining: number;
}

interface LiteralToken {
  readonly kind: 'literal';
  readonly text: 'true' | 'false' | 'null';
  readonly value: boolean | null;
  next: number;
}

type Token = NumberToken | StringToken | LiteralToken;

const escapes = new Map([
  ['"', '"'],
  ['\\', '\\'],
  ['/', '/'],
  ['b', '\b'],
  ['f', '\f'],
  ['n', '\n'],
  ['r', '\r'],
  ['t', '\t'],
]);

function limit(
  option: number | undefined,
  fallback: number,
  name: string,
): number {
  const value = option ?? fallback;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(name + ' must be a non-negative safe integer');
  }
  return value;
}

function whitespace(char: string): boolean {
  return char === ' ' || char === '\t' || char === '\n' || char === '\r';
}

function digit(char: string): boolean {
  return char >= '0' && char <= '9';
}

const nonDigitValueStarts = new Set(['[', '{', '"', '-', 't', 'f', 'n']);

function hexDigit(char: string): number {
  const code = char.charCodeAt(0);
  if (code >= 0x30 && code <= 0x39) return code - 0x30;
  const lower = code | 0x20;
  return lower >= 0x61 && lower <= 0x66 ? lower - 0x57 : -1;
}

function nextNumberState(
  state: NumberState,
  char: string,
): NumberState | undefined {
  switch (state) {
    case 'minus':
      if (digit(char)) return char === '0' ? 'zero' : 'integer';
      break;
    case 'zero':
    case 'integer':
    case 'fraction':
      if (digit(char) && state !== 'zero') return state;
      if (char === '.' && state !== 'fraction') return 'dot';
      if (char === 'e' || char === 'E') return 'exponent';
      break;
    case 'dot':
      if (digit(char)) return 'fraction';
      break;
    case 'exponent':
      if (char === '+' || char === '-') return 'sign';
      if (digit(char)) return 'power';
      break;
    case 'sign':
    case 'power':
      if (digit(char)) return 'power';
      break;
  }
  return undefined;
}

class JsonParser {
  private readonly depthLimit: number;
  private readonly stringLimit: number;
  private readonly numberLimit: number;
  private readonly totalLimit: number;
  private readonly numberMode: NonNullable<ParserOptions['numberMode']>;
  private readonly partialMode: NonNullable<ParserOptions['partial']>;
  private readonly records: JsonValue[] | undefined;
  private readonly schema: CompiledSchema | undefined;
  private readonly prefix: SchemaPrefix | undefined;
  private readonly coerce: boolean;
  private schemaResult: SchemaResult | undefined;
  private doomed = false;

  private readonly stack: Frame[] = [];
  private token: Token | undefined;
  private root: JsonValue | undefined;
  private view: ViewNode | undefined;
  private revision = 0;
  private work = 0;
  private size = 0;
  private offset = 0;
  private line = 1;
  private column = 1;
  private afterCR = false;
  private pendingRecordCR = false;

  private remainingBytes = 0;
  private codePoint = 0;
  private minByte = 0x80;
  private maxByte = 0xbf;

  private result: JsonValue | undefined;
  private source: RepairSource | undefined;
  private emitting = false;
  private failure: { readonly cause: unknown } | undefined;

  constructor(
    options: ParserOptions | RepairOptions,
    private readonly framing: ParserFraming = 'single',
    private readonly onEvent?: ParserOptions['onEvent'],
    private readonly repair?: RepairSource,
  ) {
    this.depthLimit = limit(options.maxDepth, 512, 'maxDepth');
    this.stringLimit = limit(
      options.maxStringLength,
      1_048_576,
      'maxStringLength',
    );
    this.numberLimit = limit(options.maxNumberLength, 1024, 'maxNumberLength');
    this.totalLimit = limit(options.maxTotalSize, 8_388_608, 'maxTotalSize');
    this.numberMode = options.numberMode ?? 'number';
    this.partialMode = onEvent ? (options.partial ?? 'off') : 'off';
    this.records = framing === 'single' ? undefined : [];
    this.source = repair;
    this.schema = options.schema;
    this.coerce = options.coerce === true;
    if (this.schema && this.numberMode !== 'number')
      throw new TypeError('Schemas require the default numberMode');
    this.prefix =
      onEvent && !repair ? this.schema?.prefix(this.coerce) : undefined;
  }

  get operations(): number {
    return this.work + (this.prefix?.operations ?? 0);
  }

  write(chunk: string | Uint8Array): void {
    this.checkActive();
    if (this.result !== undefined)
      throw new TypeError('Cannot write after end()');
    if (typeof chunk === 'string') {
      if (chunk.length > 0 && this.remainingBytes > 0) {
        this.fail(
          'Incomplete UTF-8 sequence before text chunk',
          'INVALID_UTF8',
        );
      }
      for (let index = 0; index < chunk.length; index++) {
        this.countInput();
        this.consume(chunk.charAt(index));
      }
    } else {
      for (const byte of chunk) {
        this.countInput();
        this.decodeByte(byte);
      }
    }
  }

  end(): JsonValue {
    this.checkActive();
    if (this.result !== undefined) return this.result;
    if (this.pendingRecordCR) this.fail('Expected LF after CR in NDJSON');
    if (this.remainingBytes > 0)
      this.fail('Incomplete UTF-8 sequence', 'INVALID_UTF8');
    const repair = this.source;
    if (repair) {
      this.source = undefined;
      this.repairInput(repair, repair.take());
    }
    this.finishValue();
    const value = this.root;
    if (this.records) {
      if (value !== undefined) this.commitRecord(value);
      if (this.framing === 'concatenated' && this.records.length === 0) {
        this.fail('Unexpected end of JSON input');
      }
      this.work += this.records.length;
      this.result = Object.freeze(this.records);
    } else {
      if (value === undefined) this.fail('Unexpected end of JSON input');
      const checked = this.checkSchema(value);
      this.result = checked;
      this.view = undefined;
      this.emit({ type: 'value', value: checked });
    }
    return this.result;
  }

  extract(text: string): JsonValue {
    if (text.length > this.totalLimit) {
      this.skipText(text, this.totalLimit);
      this.fail('Maximum input size exceeded', 'MAX_TOTAL_SIZE');
    }

    const fence = findJsonFence(text);
    if (fence && fence.end === undefined) {
      this.skipText(text, text.length);
      this.fail('Missing closing JSON fence');
    }

    // Quoted documents may themselves contain brackets and braces.
    const quoted =
      /^\ufeff?[ \t\r\n]*"/.test(text) && /"[ \t\r\n]*$/.test(text);
    const opener = !fence && !quoted ? text.search(/[[{]/) : -1;
    this.skipText(text, fence?.start ?? Math.max(0, opener));
    const end = fence?.end ?? text.length;
    while (this.offset < end) {
      this.consume(text.charAt(this.offset));
      if (opener >= 0 && this.stack.length === 0) break;
    }
    return this.end();
  }

  private repairInput(
    repair: RepairSource,
    text: string,
    lineComplete = false,
  ): void {
    const base = repair.offset;
    this.offset = base;
    this.line = repair.line;
    this.column = 1;
    this.afterCR = false;
    // Payload selection does a bounded number of full-source scans.
    this.work += text.length;
    const ndjson = this.framing === 'ndjson';
    const fence = ndjson ? undefined : findJsonFence(text);
    const end = fence?.end ?? text.length;
    if (fence) {
      this.discardProse(repair, text, 0, fence.open);
      this.diagnose(
        repair,
        'fence',
        'Removed an opening Markdown fence',
        fence.open,
      );
      this.skipText(text, fence.start);
    }

    let selected = ndjson || fence !== undefined;
    let rootContainer = false;
    let quote = '"';
    let comma = 0;
    while (this.offset - base < end) {
      const index = this.offset - base;
      const char = text.charAt(index);
      this.work++;
      if (ndjson && char === '\r') {
        if (text.charAt(index + 1) !== '\n')
          this.fail('Expected LF after CR in NDJSON');
        this.consume('\r');
        this.consume('\n');
        continue;
      }
      if (ndjson && char === '\n') {
        this.consume(char);
        continue;
      }
      const token = this.token;
      if (token?.kind === 'string') {
        this.repairString(repair, text, end, token, quote, char);
        continue;
      }

      const frame = this.stack.at(-1);
      const concatRoot = !frame && this.framing === 'concatenated';
      const comment =
        char === '#' ||
        (char === '/' &&
          '/*'.includes(text.charAt(index + 1)) &&
          index + 1 < end);
      if (token?.kind === 'number' && !nextNumberState(token.state, char)) {
        const structural =
          char === '[' || char === '{' || quoteEnd(char) !== undefined;
        if (
          comment ||
          whitespace(char) ||
          (frame !== undefined &&
            (structural || char === ',' || char === ']' || char === '}')) ||
          (concatRoot &&
            (nonDigitValueStarts.has(char) ||
              structural ||
              literalValues.has(wordAt(text, index) ?? '')))
        ) {
          this.finishNumber(token);
          this.commitConcatenated();
        }
      }
      if (comment && this.token === undefined) {
        this.skipComment(repair, text, end, ndjson);
        continue;
      }
      if (
        this.token ||
        whitespace(char) ||
        (this.offset === 0 && char === '\ufeff')
      ) {
        this.consume(char);
        continue;
      }

      const word = concatRoot
        ? (strictWordAt(text, index) ?? wordAt(text, index))
        : wordAt(text, index);
      const valueStart = valueStarts(char, word);
      if (!selected) {
        selected = true;
        if (!valueStart) {
          const opener = openerAt(text, index);
          if (opener !== undefined) {
            this.discardProse(repair, text, index, opener);
            this.skipText(text, opener);
            continue;
          }
        }
      }

      if (
        !frame &&
        !fence &&
        !ndjson &&
        rootContainer &&
        !valueStart &&
        startsProse(text, index)
      ) {
        this.discardProse(repair, text, index, end);
        this.skipText(text, end);
        break;
      }
      if (!frame) rootContainer = char === '[' || char === '{';

      if (frame?.state === 'arrayAfter' || frame?.state === 'objectAfter') {
        const next =
          frame.state === 'arrayAfter'
            ? valueStart
            : word !== undefined || quoteEnd(char) !== undefined;
        if (char === ',') comma = this.offset;
        else if (next) {
          this.diagnose(repair, 'missing-comma', 'Inserted a missing comma');
          this.consumeGrammar(',');
        }
      } else if (
        frame &&
        ((frame.state === 'arrayValue' && char === ']') ||
          (frame.state === 'objectKey' && char === '}'))
      ) {
        this.diagnose(
          repair,
          'trailing-comma',
          'Removed a trailing comma',
          comma,
        );
        frame.state = char === ']' ? 'arrayAfter' : 'objectAfter';
      }

      const state = frame?.state;
      const isKey = state === 'objectStart' || state === 'objectKey';
      if (word !== undefined && isKey) {
        this.diagnose(repair, 'unquoted-key', 'Quoted an object key');
        this.readBareString(repair, text, index + word.length, true);
        continue;
      }
      if (word !== undefined && !isKey) {
        const value = literalValues.get(word);
        if (value !== undefined) {
          this.readRepairLiteral(repair, text, index + word.length, value);
          continue;
        }
        if (!isJsonWord(word)) this.fail('Expected a JSON value');
      }
      const closing = quoteEnd(char);
      if (closing !== undefined) {
        quote = closing;
        if (char !== '"')
          this.diagnose(repair, 'quotes', 'Normalized a string delimiter');
        this.consumeJson('"');
        this.advance(char);
      } else {
        this.consume(char);
      }
    }

    if (lineComplete) {
      repair.offset = this.offset;
      repair.line = this.line;
      return;
    }
    this.closeUnfinished(repair, comma);
    if (!ndjson && this.root === undefined && !this.records?.length) {
      this.fail('Unexpected end of JSON input');
    }
    if (fence?.end !== undefined) {
      this.diagnose(
        repair,
        'fence',
        'Removed a closing Markdown fence',
        fence.close,
      );
      this.discardProse(repair, text, fence.after, text.length);
    } else if (fence) {
      this.diagnose(repair, 'truncated', 'Missing closing Markdown fence');
    }
  }

  private repairString(
    repair: RepairSource,
    text: string,
    end: number,
    token: StringToken,
    quote: string,
    char: string,
  ): void {
    if (token.mode !== 'plain') {
      this.consume(char);
      return;
    }
    if (char === quote) {
      this.consumeString(token, '"');
      this.commitConcatenated();
    } else if (
      char === '\\' &&
      !validEscape(text, this.offset - repair.offset, end)
    ) {
      const index = this.offset - repair.offset;
      const next = text.charAt(index + 1);
      this.diagnose(repair, 'invalid-escape', 'Normalized an invalid escape');
      if (index + 1 < end && next === quote) {
        this.advance(char);
        this.append(token, next);
        this.advance(next);
        return;
      }
      this.append(token, char);
    } else if (char === '"' || char.charCodeAt(0) < 0x20) {
      if (char !== '"') {
        this.diagnose(
          repair,
          'control-character',
          'Preserved an unescaped control character',
        );
      }
      this.append(token, char);
    } else {
      this.consumeString(token, char);
    }
    this.advance(char);
  }

  private skipComment(
    repair: RepairSource,
    text: string,
    end: number,
    ndjson: boolean,
  ): void {
    const start = this.offset;
    const base = repair.offset;
    const index = start - base;
    const block = text.startsWith('/*', index);
    this.skipText(text, index + (text.charAt(index) === '#' ? 1 : 2), base);
    while (this.offset - base < end) {
      const current = this.offset - base;
      const char = text.charAt(current);
      if (char === '\r' || char === '\n') {
        if (!block) break;
        if (ndjson) this.fail('Block comments cannot span NDJSON records');
      }
      if (block && current + 1 < end && text.startsWith('*/', current)) {
        this.skipText(text, current + 2, base);
        this.diagnose(repair, 'comment', 'Removed a comment', start);
        return;
      }
      this.advance(char);
    }
    if (block) this.fail('Unfinished block comment');
    this.diagnose(repair, 'comment', 'Removed a comment', start);
  }

  private readBareString(
    repair: RepairSource,
    text: string,
    end: number,
    key: boolean,
  ): void {
    if (key) this.startKey('"');
    else this.consumeJson('"');
    const token = this.token as StringToken;
    while (this.offset - repair.offset < end) {
      const char = text.charAt(this.offset - repair.offset);
      this.append(token, char);
      this.advance(char);
    }
    this.consumeString(token, '"');
    this.commitConcatenated();
  }

  private readRepairLiteral(
    repair: RepairSource,
    text: string,
    end: number,
    value: boolean | null,
  ): void {
    if (repair.literalPolicy === 'reject')
      this.fail('Non-JSON literal rejected by literal policy');
    this.diagnose(repair, 'literal', 'Normalized a non-JSON literal');
    if (repair.literalPolicy === 'string') {
      this.readBareString(repair, text, end, false);
    } else {
      this.consumeJson('n');
      this.skipText(text, end, repair.offset);
      this.finishScalar(value);
      this.commitConcatenated();
    }
  }

  private closeUnfinished(repair: RepairSource, comma: number): void {
    if (this.token?.kind === 'string') {
      this.diagnose(repair, 'truncated', 'Closed an unfinished string');
      this.consumeString(this.token, '"');
    }
    if (this.token?.kind === 'number') this.finishNumber(this.token);
    while (this.stack.length > 0) {
      const frame = this.stack.at(-1) as Frame;
      if (frame.state === 'objectColon' || frame.state === 'objectValue') {
        this.fail('Unexpected end of JSON input');
      }
      if (frame.state === 'arrayValue' || frame.state === 'objectKey') {
        this.diagnose(
          repair,
          'trailing-comma',
          'Removed a trailing comma',
          comma,
        );
      }
      const array = Array.isArray(frame.container.value);
      this.diagnose(
        repair,
        'truncated',
        array ? 'Closed an unfinished array' : 'Closed an unfinished object',
      );
      this.close(frame);
    }
  }

  private diagnose(
    repair: RepairSource,
    kind: RepairDiagnosticKind,
    message: string,
    offset = this.offset,
  ): void {
    const diagnostic = Object.freeze({ kind, offset, message });
    if (kind === 'truncated') repair.truncated = true;
    repair.diagnostics.push(diagnostic);
    this.notify(repair.onEvent, { type: 'diagnostic', diagnostic });
  }

  private discardProse(
    repair: RepairSource,
    text: string,
    start: number,
    end: number,
  ): void {
    const offset = proseAt(text, start, end);
    if (offset !== undefined)
      this.diagnose(
        repair,
        'prose',
        'Ignored text outside the JSON payload',
        offset,
      );
  }

  private skipText(text: string, end: number, base = 0): void {
    while (this.offset - base < end)
      this.advance(text.charAt(this.offset - base));
  }

  private finishValue(): void {
    if (this.token?.kind === 'number') this.finishNumber(this.token);
    if (this.token || this.stack.length > 0) {
      this.fail('Unexpected end of JSON input');
    }
  }

  private commitRecord(value: JsonValue): void {
    this.work++;
    const checked = this.checkSchema(value);
    this.records?.push(checked);
    this.schemaResult = undefined;
    this.doomed = false;
    this.root = undefined;
    this.view = undefined;
    this.emit({ type: 'value', value: checked });
  }

  private reportDoom(issue: SchemaIssue | undefined): void {
    if (!issue || this.doomed) return;
    this.doomed = true;
    this.emit({ type: 'doomed', issue });
  }

  private schemaComplete(value: JsonValue): void {
    if (!this.prefix) return;
    this.reportDoom(this.prefix.complete(value));
    if (this.stack.length === 0) {
      this.schemaResult = this.schema?.validate(value, { coerce: this.coerce });
      if (this.schemaResult?.valid === false)
        this.reportDoom(this.schemaResult.issue);
    }
  }

  private checkSchema(value: JsonValue): JsonValue {
    const result =
      this.schemaResult ??
      this.schema?.validate(value, { coerce: this.coerce });
    if (!result) return value;
    if (!result.valid) {
      const error = new SchemaValidationError(
        result.issue,
        this.offset,
        this.line,
        this.column,
      );
      this.reportDoom(result.issue);
      this.failure = { cause: error };
      this.emit({ type: 'error', error });
      throw error;
    }
    for (const entry of result.diagnostics) {
      const diagnostic = {
        ...entry,
        offset: this.offset,
        message: 'Coerced a JSON string to a number',
      };
      this.repair?.diagnostics.push(diagnostic);
      this.emit({ type: 'coercion', diagnostic });
    }
    return result.value;
  }

  private checkActive(): void {
    if (this.emitting)
      throw new TypeError(
        'Cannot call write() or end() inside an event handler',
      );
    if (this.failure) throw this.failure.cause;
  }

  private emit(event: ParserEvent): void {
    this.notify(this.onEvent, event);
  }

  private notify<Event extends RepairParserEvent>(
    listener: ((event: Event) => void) | undefined,
    event: Event,
  ): void {
    if (!listener) return;
    this.work++;
    this.emitting = true;
    try {
      listener(event);
    } catch (cause) {
      this.failure ??= { cause };
      throw cause;
    } finally {
      this.emitting = false;
    }
  }

  private fail(message: string, code: ParseErrorCode = 'SYNTAX'): never {
    const error = new JsonParseError(
      message,
      code,
      this.offset,
      this.line,
      this.column,
    );
    this.failure = { cause: error };
    this.emit({ type: 'error', error });
    throw error;
  }

  private countInput(): void {
    this.work++;
    if (this.size >= this.totalLimit) {
      if (this.pendingRecordCR) this.advance('\r');
      this.fail('Maximum input size exceeded', 'MAX_TOTAL_SIZE');
    }
    this.size++;
  }

  private decodeByte(byte: number): void {
    this.work++;
    if (this.pendingRecordCR && byte !== 0x0a) {
      this.fail('Expected LF after CR in NDJSON');
    }
    if (this.remainingBytes > 0) {
      if (byte < this.minByte || byte > this.maxByte) {
        this.fail('Invalid UTF-8 continuation byte', 'INVALID_UTF8');
      }
      this.codePoint = (this.codePoint << 6) | (byte & 0x3f);
      this.remainingBytes--;
      this.minByte = 0x80;
      this.maxByte = 0xbf;
      if (this.remainingBytes === 0) {
        const decoded = String.fromCodePoint(this.codePoint);
        for (let index = 0; index < decoded.length; index++)
          this.consume(decoded.charAt(index));
      }
      return;
    }

    // RFC 3629 section 4. Restrict the first continuation byte wherever the
    // lead byte alone cannot exclude overlongs, surrogates or out-of-range values.
    if (byte <= 0x7f) {
      this.consume(String.fromCharCode(byte));
    } else if (byte >= 0xc2 && byte <= 0xdf) {
      this.remainingBytes = 1;
      this.codePoint = byte & 0x1f;
    } else if (byte >= 0xe0 && byte <= 0xef) {
      this.remainingBytes = 2;
      this.codePoint = byte & 0x0f;
      if (byte === 0xe0) this.minByte = 0xa0;
      if (byte === 0xed) this.maxByte = 0x9f;
    } else if (byte >= 0xf0 && byte <= 0xf4) {
      this.remainingBytes = 3;
      this.codePoint = byte & 0x07;
      if (byte === 0xf0) this.minByte = 0x90;
      if (byte === 0xf4) this.maxByte = 0x8f;
    } else {
      this.fail('Invalid UTF-8 lead byte', 'INVALID_UTF8');
    }
  }

  private consume(char: string): void {
    this.work++;
    const source = this.source;
    if (source) {
      source.append(char);
      this.advance(char);
      if (this.framing === 'ndjson' && char === '\n') {
        this.source = undefined;
        this.repairInput(source, source.take(), true);
        this.source = source;
      }
      return;
    }
    if (this.framing === 'ndjson') {
      // Keep the CR position until LF arrives, even across a chunk boundary.
      if (this.pendingRecordCR && char !== '\n') {
        this.fail('Expected LF after CR in NDJSON');
      }
      if (char === '\r') {
        this.pendingRecordCR = true;
        return;
      }
      if (char === '\n') {
        this.finishValue();
        if (this.root !== undefined) this.commitRecord(this.root);
        if (this.pendingRecordCR) this.advance('\r');
        this.pendingRecordCR = false;
        this.advance(char);
        return;
      }
    }

    this.consumeJson(char);
    this.commitConcatenated();
    this.advance(char);
  }

  private commitConcatenated(): void {
    if (
      this.framing === 'concatenated' &&
      this.root !== undefined &&
      this.stack.length === 0
    ) {
      this.commitRecord(this.root);
    }
  }

  private consumeJson(char: string): void {
    const token = this.token;
    if (token?.kind === 'string') {
      this.consumeString(token, char);
    } else if (token?.kind === 'literal') {
      if (char !== token.text.charAt(token.next)) this.fail('Invalid literal');
      token.next++;
      if (token.next === token.text.length) this.finishScalar(token.value);
    } else if (token?.kind === 'number') {
      const next = nextNumberState(token.state, char);
      if (next) {
        token.state = next;
        if (next === 'dot' || next === 'exponent') token.integer = false;
        this.append(token, char);
      } else {
        const adjacentValue =
          this.framing === 'concatenated' &&
          this.stack.length === 0 &&
          nonDigitValueStarts.has(char);
        if (
          !adjacentValue &&
          !whitespace(char) &&
          char !== ',' &&
          char !== ']' &&
          char !== '}'
        ) {
          this.fail('Invalid number');
        }
        const value = this.finishNumber(token);
        if (adjacentValue) this.commitRecord(value);
        this.consumeGrammar(char);
      }
    } else if (char !== '\ufeff' || this.offset !== 0) {
      this.consumeGrammar(char);
    }
  }

  private advance(char: string): void {
    this.offset++;
    if (char === '\r' || char === '\n') {
      if (char === '\r' || !this.afterCR) this.line++;
      this.column = 1;
    } else {
      this.column++;
    }
    this.afterCR = char === '\r';
  }

  private consumeGrammar(char: string): void {
    this.work++;
    if (whitespace(char)) return;
    const frame = this.stack.at(-1);
    if (!frame) {
      if (this.root !== undefined)
        this.fail('Unexpected data after the top-level value');
      this.startValue(char);
      return;
    }

    switch (frame.state) {
      case 'arrayStart':
        if (char === ']') this.close(frame);
        else this.startValue(char);
        break;
      case 'arrayValue':
      case 'objectValue':
        this.startValue(char);
        break;
      case 'arrayAfter':
        if (char === ']') this.close(frame);
        else if (char === ',') {
          frame.state = 'arrayValue';
          this.reportDoom(this.prefix?.comma());
        } else this.fail('Expected comma or closing bracket');
        break;
      case 'objectStart':
        if (char === '}') {
          this.close(frame);
          break;
        }
        this.startKey(char);
        break;
      case 'objectKey':
        this.startKey(char);
        break;
      case 'objectColon':
        if (char !== ':') this.fail('Expected colon after object key');
        frame.state = 'objectValue';
        break;
      case 'objectAfter':
        if (char === '}') this.close(frame);
        else if (char === ',') frame.state = 'objectKey';
        else this.fail('Expected comma or closing brace');
        break;
    }
  }

  private startKey(char: string): void {
    if (char !== '"') this.fail('Expected a quoted object key');
    this.token = {
      kind: 'string',
      key: true,
      parts: [],
      mode: 'plain',
      hex: 0,
      remaining: 0,
    };
  }

  private startValue(char: string): void {
    const path = this.valuePath();
    if (char === '[' || char === '{') {
      if (this.stack.length >= this.depthLimit) {
        this.fail('Maximum container depth exceeded', 'MAX_DEPTH');
      }
      const array = char === '[';
      this.reportDoom(this.prefix?.start(array ? 'array' : 'object'));
      const container = new Container(array ? 'array' : 'object');
      const op = this.store(container.value, container);
      this.stack.push({
        container,
        path,
        state: array ? 'arrayStart' : 'objectStart',
        key: '',
        count: 0,
      });
      // Each operation gets its own empty container. Patch consumers commonly
      // insert operation values by reference and then mutate them.
      this.partial(
        path,
        'inProgress',
        path,
        this.partialMode === 'patch'
          ? { op, value: array ? [] : {} }
          : undefined,
      );
      return;
    }
    let kind: Kind | boolean | null;
    if (char === '"') {
      kind = 'string';
      this.token = {
        kind: 'string',
        key: false,
        parts: [],
        mode: 'plain',
        hex: 0,
        remaining: 0,
      };
    } else if (char === 't' || char === 'f' || char === 'n') {
      kind = char === 'n' ? null : char === 't';
      const text = char === 't' ? 'true' : char === 'f' ? 'false' : 'null';
      this.token = {
        kind: 'literal',
        text,
        value: kind,
        next: 1,
      };
    } else if (char === '-' || digit(char)) {
      kind = 'number';
      const state = char === '-' ? 'minus' : char === '0' ? 'zero' : 'integer';
      const number: NumberToken = {
        kind: 'number',
        state,
        parts: [],
        integer: true,
      };
      this.append(number, char);
      this.token = number;
    } else {
      this.fail('Expected a JSON value');
    }
    this.reportDoom(this.prefix?.start(kind));
    this.partial(path, 'inProgress', path);
  }

  private consumeString(token: StringToken, char: string): void {
    if (token.mode === 'hex') {
      const digit = hexDigit(char);
      if (digit < 0) this.fail('Invalid hexadecimal digit in Unicode escape');
      token.hex = token.hex * 16 + digit;
      token.remaining--;
      if (token.remaining === 0) {
        this.append(token, String.fromCharCode(token.hex));
        token.mode = 'plain';
      }
    } else if (token.mode === 'escape') {
      if (char === 'u') {
        token.mode = 'hex';
        token.hex = 0;
        token.remaining = 4;
      } else {
        const decoded = escapes.get(char);
        if (decoded === undefined) this.fail('Invalid string escape');
        this.append(token, decoded);
        token.mode = 'plain';
      }
    } else if (char === '\\') {
      token.mode = 'escape';
    } else if (char === '"') {
      this.work += token.parts.length;
      const value = token.parts.join('');
      if (token.key) this.finishKey(value);
      else this.finishScalar(value);
    } else {
      if (char.charCodeAt(0) < 0x20)
        this.fail('Unescaped control character in string');
      this.append(token, char);
    }
  }

  private append(token: StringToken | NumberToken, char: string): void {
    this.work++;
    const isString = token.kind === 'string';
    if (
      token.parts.length >= (isString ? this.stringLimit : this.numberLimit)
    ) {
      this.fail(
        isString
          ? 'Maximum string length exceeded'
          : 'Maximum number length exceeded',
        isString ? 'MAX_STRING_LENGTH' : 'MAX_NUMBER_LENGTH',
      );
    }
    token.parts.push(char);
    if (this.prefix && !this.doomed && isString && !token.key)
      this.reportDoom(this.prefix.unit(char));
  }

  private finishNumber(token: NumberToken): JsonScalar {
    if (
      token.state !== 'zero' &&
      token.state !== 'integer' &&
      token.state !== 'fraction' &&
      token.state !== 'power'
    ) {
      this.fail('Incomplete JSON number');
    }
    this.work += token.parts.length;
    const source = token.parts.join('');
    let value: JsonScalar = source;
    if (this.numberMode === 'number') {
      this.work += source.length;
      value = Number(source);
    } else if (this.numberMode === 'bigint' && token.integer) {
      this.work += source.length;
      value = BigInt(source);
    }
    this.finishScalar(value);
    return value;
  }

  private finishKey(key: string): void {
    // A key token starts only while the top frame is an object.
    const frame = this.stack.at(-1) as Frame;
    this.token = undefined;
    frame.key = key;
    frame.state = 'objectColon';
    this.reportDoom(this.prefix?.key(key));
    if (this.onEvent) {
      const path: Path = { parent: frame.path, segment: key };
      let location: string | undefined;
      this.emit({
        type: 'key',
        key,
        get path() {
          return (location ??= pointer(path));
        },
      });
    }
  }

  private finishScalar(value: JsonScalar): void {
    const path = this.valuePath();
    this.token = undefined;
    const op = this.store(value, value);
    this.schemaComplete(value);
    this.partial(path, 'complete', this.openPath(), { op, value });
  }

  private valuePath(): Path | undefined {
    const frame = this.stack.at(-1);
    if (!frame) return undefined;
    const segment = Array.isArray(frame.container.value)
      ? String(frame.container.value.length)
      : frame.key;
    return { parent: frame.path, segment };
  }

  private openPath(): Path | undefined | null {
    const frame = this.stack.at(-1);
    return frame ? frame.path : null;
  }

  private store(value: JsonValue, node: ViewNode): PatchOperation['op'] {
    this.work++;
    this.revision++;
    const frame = this.stack.at(-1);
    if (!frame) {
      this.root = value;
      this.view = node;
      return 'add';
    }
    const target = frame.container.value;
    const array = Array.isArray(target);
    const key = array ? String(target.length) : frame.key;
    const op = !array && Object.hasOwn(target, key) ? 'replace' : 'add';
    setMember(target, key, value);
    if (this.partialMode === 'snapshot') {
      (frame.container.entries ??= []).push({
        key,
        node,
        revision: this.revision,
      });
    }
    frame.count++;
    frame.state = array ? 'arrayAfter' : 'objectAfter';
    return op;
  }

  private close(frame: Frame): void {
    this.work += 1 + frame.count;
    Object.freeze(frame.container.value);
    frame.container.closedAt = ++this.revision;
    this.stack.pop();
    this.schemaComplete(frame.container.value);
    this.partial(frame.path, 'complete', this.openPath());
  }

  private partial(
    path: Path | undefined,
    status: 'inProgress' | 'complete',
    active: Path | undefined | null,
    change?: Omit<PatchOperation, 'path'>,
  ): void {
    if (this.partialMode === 'off') return;
    let location: string | undefined;
    if (this.partialMode === 'snapshot') {
      this.emit({
        type: 'partial',
        mode: 'snapshot',
        status,
        get path() {
          return (location ??= pointer(path));
        },
        snapshot: snapshot(this.view, this.revision, active),
      });
    } else {
      let operations: readonly PatchOperation[] | undefined;
      this.emit({
        type: 'partial',
        mode: 'patch',
        status,
        get path() {
          return (location ??= pointer(path));
        },
        get operations() {
          operations ??= Object.freeze(
            change
              ? [
                  Object.freeze({
                    ...change,
                    path: (location ??= pointer(path)),
                  }),
                ]
              : [],
          );
          return operations;
        },
      });
    }
  }
}

export function createParser<Framing extends ParserFraming>(
  options: RepairOptions & { readonly framing: Framing },
): RepairParser<Framing>;
export function createParser(
  options: RepairOptions & { readonly framing?: undefined },
): RepairParser;
export function createParser(
  options: RepairOptions,
): RepairParser<ParserFraming>;
export function createParser<Framing extends ParserFraming>(
  options: ParserOptions & { readonly framing: Framing },
): Parser<Framing>;
export function createParser(options?: ParserOptions): Parser;
export function createParser(
  options: ParserOptions | RepairOptions = {},
): Parser<ParserFraming> | RepairParser<ParserFraming> {
  const source =
    options.mode === 'repair' ? new RepairSource(options) : undefined;
  const parser = new JsonParser(
    options,
    options.framing,
    options.onEvent,
    source,
  );
  if (!source) return parser;
  let result: RepairResult<ParserFraming> | undefined;
  return {
    get operations() {
      return parser.operations;
    },
    write: (chunk) => {
      parser.write(chunk);
    },
    end() {
      return (result ??= Object.freeze({
        value: parser.end(),
        diagnostics: Object.freeze(source.diagnostics),
        truncated: source.truncated,
      }));
    },
  };
}

export function extractJson(
  text: string,
  options: RepairExtractOptions,
): RepairResult;
export function extractJson(
  text: string,
  options?: ExtractJsonOptions,
): JsonValue;
export function extractJson(
  text: string,
  options: ExtractJsonOptions | RepairExtractOptions = {},
): JsonValue | RepairResult<ParserFraming> {
  if (options.mode === 'repair') {
    const parser = createParser(options);
    parser.write(text);
    return parser.end();
  }
  return new JsonParser(options).extract(text);
}
