import type {
  CoercionDiagnostic,
  CompiledSchema,
  SchemaIssue,
} from './schema.js';

export type JsonScalar = string | number | bigint | boolean | null;
export type JsonValue =
  JsonScalar | readonly JsonValue[] | { readonly [key: string]: JsonValue };

export type ParseErrorCode =
  | 'SYNTAX'
  | 'SCHEMA'
  | 'INVALID_UTF8'
  | 'MAX_DEPTH'
  | 'MAX_STRING_LENGTH'
  | 'MAX_NUMBER_LENGTH'
  | 'MAX_TOTAL_SIZE';

export class JsonParseError extends SyntaxError {
  override readonly name: string = 'JsonParseError';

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

export class SchemaValidationError extends JsonParseError {
  override readonly name = 'SchemaValidationError';

  constructor(
    readonly issue: SchemaIssue,
    offset: number,
    line: number,
    column: number,
  ) {
    super(issue.message, 'SCHEMA', offset, line, column);
  }
}

export interface ParserCoercionDiagnostic extends CoercionDiagnostic {
  readonly offset: number;
  readonly message: string;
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
  | { readonly type: 'doomed'; readonly issue: SchemaIssue }
  | { readonly type: 'coercion'; readonly diagnostic: ParserCoercionDiagnostic }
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
  readonly mode?: 'strict';
  readonly framing?: ParserFraming;
  readonly maxDepth?: number;
  readonly maxStringLength?: number;
  readonly maxNumberLength?: number;
  readonly maxTotalSize?: number;
  readonly schema?: CompiledSchema;
  readonly coerce?: boolean;
  readonly numberMode?: 'number' | 'string' | 'bigint';
  readonly partial?: 'off' | 'snapshot' | 'patch';
  readonly onEvent?: (event: ParserEvent) => void;
}

export type RepairDiagnosticKind =
  | 'prose'
  | 'fence'
  | 'comment'
  | 'trailing-comma'
  | 'missing-comma'
  | 'quotes'
  | 'unquoted-key'
  | 'control-character'
  | 'invalid-escape'
  | 'literal'
  | 'truncated';

export interface RepairDiagnostic {
  readonly kind: RepairDiagnosticKind;
  readonly offset: number;
  readonly message: string;
}

export type RepairParserEvent =
  | ParserEvent
  | { readonly type: 'diagnostic'; readonly diagnostic: RepairDiagnostic };

export interface RepairOptions extends Omit<ParserOptions, 'mode' | 'onEvent'> {
  readonly onEvent?: (event: RepairParserEvent) => void;
  readonly mode: 'repair';
  readonly literalPolicy?: 'normalize' | 'reject' | 'string';
}

export interface RepairResult<Framing extends ParserFraming = 'single'> {
  readonly value: Framing extends 'single' ? JsonValue : readonly JsonValue[];
  readonly diagnostics: readonly (
    RepairDiagnostic | ParserCoercionDiagnostic
  )[];
  readonly truncated: boolean;
}

export interface RepairParser<
  Framing extends ParserFraming = 'single',
> extends Omit<Parser<Framing>, 'end'> {
  end(): RepairResult<Framing>;
}

export interface Parser<Framing extends ParserFraming = 'single'> {
  readonly operations: number;
  write(chunk: string | Uint8Array): void;
  end(): Framing extends 'single' ? JsonValue : readonly JsonValue[];
}

export type ExtractJsonOptions = Pick<
  ParserOptions,
  | 'mode'
  | 'maxDepth'
  | 'maxStringLength'
  | 'maxNumberLength'
  | 'maxTotalSize'
  | 'numberMode'
>;

export type RepairExtractOptions = Omit<ExtractJsonOptions, 'mode'> &
  Pick<RepairOptions, 'mode' | 'literalPolicy'>;
