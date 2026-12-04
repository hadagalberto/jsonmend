export type JsonScalar = string | number | bigint | boolean | null;
export type JsonValue =
  JsonScalar | readonly JsonValue[] | { readonly [key: string]: JsonValue };

export type ParseErrorCode =
  | 'SYNTAX'
  | 'INVALID_UTF8'
  | 'MAX_DEPTH'
  | 'MAX_STRING_LENGTH'
  | 'MAX_NUMBER_LENGTH'
  | 'MAX_TOTAL_SIZE';

export class JsonParseError extends SyntaxError {
  override readonly name = 'JsonParseError';

  constructor(
    message: string,
    readonly code: ParseErrorCode,
    readonly offset: number,
    readonly line: number,
    readonly column: number,
  ) {
    super(
      `${message} (line ${String(line)}, column ${String(column)}, offset ${String(offset)})`,
    );
  }
}

export interface PartialSnapshot {
  readonly value: JsonValue | undefined;
  readonly completed: readonly string[];
  readonly inProgress: readonly string[];
}

export interface PatchOperation {
  readonly op: 'add' | 'replace';
  readonly path: string;
  readonly value: JsonValue;
}

interface PartialEvent {
  readonly type: 'partial';
  readonly path: string;
  readonly status: 'inProgress' | 'complete';
}

export type ParserEvent =
  | { readonly type: 'value'; readonly value: JsonValue }
  | { readonly type: 'key'; readonly key: string; readonly path: string }
  | { readonly type: 'error'; readonly error: JsonParseError }
  | (PartialEvent & {
      readonly mode: 'snapshot';
      readonly snapshot: PartialSnapshot;
    })
  | (PartialEvent & {
      readonly mode: 'patch';
      readonly operations: readonly PatchOperation[];
    });

export type ParserFraming = 'single' | 'ndjson' | 'concatenated';

export interface ParserOptions {
  readonly framing?: ParserFraming;
  readonly maxDepth?: number;
  readonly maxStringLength?: number;
  readonly maxNumberLength?: number;
  readonly maxTotalSize?: number;
  readonly numberMode?: 'number' | 'string' | 'bigint';
  readonly partial?: 'off' | 'snapshot' | 'patch';
  readonly onEvent?: (event: ParserEvent) => void;
}

export interface Parser<Framing extends ParserFraming = 'single'> {
  readonly operations: number;
  write(chunk: string | Uint8Array): void;
  end(): Framing extends 'single' ? JsonValue : readonly JsonValue[];
}

export type ExtractJsonOptions = Pick<
  ParserOptions,
  | 'maxDepth'
  | 'maxStringLength'
  | 'maxNumberLength'
  | 'maxTotalSize'
  | 'numberMode'
>;
