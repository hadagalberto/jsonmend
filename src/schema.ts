import { SchemaPrefix } from './schema-prefix.js';
import {
  buildRules,
  checkNumbers,
  decimal,
  itemRule,
  propertyRule,
  segment,
  validateRule,
} from './schema-rules.js';
import type { Rule, SchemaIssue } from './schema-rules.js';
import type { JsonValue } from './types.js';

export { SchemaDefinitionError } from './schema-rules.js';
export { SchemaValidationError } from './types.js';
export type { SchemaIssue } from './schema-rules.js';

export interface CoercionDiagnostic {
  readonly kind: 'coercion';
  readonly path: string;
  readonly from: string;
  readonly to: number;
}

export type SchemaResult =
  | {
      readonly valid: true;
      readonly value: JsonValue;
      readonly diagnostics: readonly CoercionDiagnostic[];
    }
  | { readonly valid: false; readonly issue: SchemaIssue };

export interface SchemaValidationOptions {
  readonly coerce?: boolean;
}

export interface CompiledSchema {
  validate(value: JsonValue, options?: SchemaValidationOptions): SchemaResult;
  /** @internal Creates parser-private state for a single stream. */
  prefix(coerce: boolean): SchemaPrefix;
}

const jsonNumber = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?(?![\s\S])/;

function toNumber(text: string, integerOnly: boolean): number | undefined {
  if (!jsonNumber.test(text)) return undefined;
  const value = Number(text);
  if (
    !Number.isFinite(value) ||
    (integerOnly && !Number.isInteger(value)) ||
    (Number.isInteger(value) && !Number.isSafeInteger(value))
  )
    return undefined;
  const source = decimal(text);
  const converted = decimal(String(value));
  return source.digits === converted.digits &&
    source.exponent === converted.exponent
    ? value
    : undefined;
}

function conjuncts(rules: readonly Rule[]): readonly Rule[] {
  const seen = new Set<Rule>();
  const pending = [...rules];
  for (const rule of pending) {
    if (seen.has(rule)) continue;
    seen.add(rule);
    for (const child of rule.same) pending.push(child);
  }
  return [...seen];
}

// A container whose members are being coerced. `source` holds the original
// members in document order and `results` their coerced values so far.
class Pending {
  readonly results: JsonValue[] = [];

  constructor(
    readonly original: JsonValue,
    readonly rules: readonly Rule[],
    readonly path: string,
    readonly keys: readonly string[] | undefined,
    readonly source: readonly JsonValue[],
  ) {}
}

function visit(
  value: JsonValue,
  inherited: readonly Rule[],
  path: string,
  diagnostics: CoercionDiagnostic[],
): JsonValue | Pending {
  const rules = conjuncts(inherited);
  if (rules.length === 0) return value;
  if (typeof value === 'string') {
    let numeric = false;
    let integerOnly = false;
    for (const rule of rules) {
      const types = rule.types;
      if (types && !types.includes('string')) {
        if (types.includes('number')) numeric = true;
        else if (types.includes('integer')) {
          numeric = true;
          integerOnly = true;
        }
      }
    }
    const converted = numeric ? toNumber(value, integerOnly) : undefined;
    if (converted !== undefined) {
      diagnostics.push({ kind: 'coercion', path, from: value, to: converted });
      return converted;
    }
  } else if (Array.isArray(value)) {
    return new Pending(value, rules, path, undefined, value);
  } else if (value !== null && typeof value === 'object') {
    const entries = Object.entries<JsonValue>(value);
    return new Pending(
      value,
      rules,
      path,
      entries.map(([key]) => key),
      entries.map(([, entry]) => entry),
    );
  }
  return value;
}

// Coerces members depth first in document order with an explicit stack, so
// the depth handled is not bounded by the call stack. A container is copied
// and frozen only when one of its members changed.
function coerce(
  value: JsonValue,
  inherited: readonly Rule[],
  path: string,
  diagnostics: CoercionDiagnostic[],
): JsonValue {
  const first = visit(value, inherited, path, diagnostics);
  if (!(first instanceof Pending)) return first;
  const stack = [first];
  let done: JsonValue = value;
  for (let top = stack.at(-1); top; top = stack.at(-1)) {
    const index = top.results.length;
    if (index < top.source.length) {
      const key = top.keys?.[index];
      const matching = top.rules
        .map((rule) =>
          key === undefined ? itemRule(rule, index) : propertyRule(rule, key),
        )
        .filter((rule) => rule !== undefined);
      const next = visit(
        top.source[index] as JsonValue,
        matching,
        top.path + (key === undefined ? '/' + String(index) : segment(key)),
        diagnostics,
      );
      if (next instanceof Pending) stack.push(next);
      else top.results.push(next);
      continue;
    }
    stack.pop();
    const { keys, results, source } = top;
    done = results.some((item, i) => item !== source[i])
      ? Object.freeze(
          keys
            ? Object.fromEntries(
                keys.map((key, i) => [key, results[i] as JsonValue]),
              )
            : results,
        )
      : top.original;
    stack.at(-1)?.results.push(done);
  }
  return done;
}

export function compileSchema(source: unknown): CompiledSchema {
  const rule = buildRules(source);
  return Object.freeze({
    validate(
      value: JsonValue,
      options?: SchemaValidationOptions,
    ): SchemaResult {
      const invalidNumber = checkNumbers(value, '');
      if (invalidNumber) return { valid: false, issue: invalidNumber };
      const problem = validateRule(rule, value, '');
      if (!problem) return { valid: true, value, diagnostics: [] };
      if (options?.coerce) {
        const diagnostics: CoercionDiagnostic[] = [];
        const converted = coerce(value, [rule], '', diagnostics);
        if (diagnostics.length) {
          const failure = validateRule(rule, converted, '');
          return failure
            ? { valid: false, issue: failure }
            : { valid: true, value: converted, diagnostics };
        }
      }
      return { valid: false, issue: problem };
    },
    prefix(coerce: boolean) {
      return new SchemaPrefix(rule, coerce);
    },
  });
}

export interface StandardSchemaIssue {
  readonly message: string;
  readonly path?:
    readonly (PropertyKey | { readonly key: PropertyKey })[] | undefined;
}

export type StandardSchemaResult<Output> =
  | { readonly value: Output; readonly issues?: undefined }
  | { readonly issues: readonly StandardSchemaIssue[] };

export interface StandardSchema<Input = unknown, Output = Input> {
  readonly '~standard': {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (
      value: unknown,
    ) => StandardSchemaResult<Output> | Promise<StandardSchemaResult<Output>>;
    readonly types?:
      { readonly input: Input; readonly output: Output } | undefined;
  };
}

export async function validateStandard<Output>(
  schema: StandardSchema<unknown, Output>,
  value: unknown,
): Promise<StandardSchemaResult<Output>> {
  const input: {
    '~standard'?: {
      version?: number;
      validate?: StandardSchema<unknown, Output>['~standard']['validate'];
    };
  } = schema;
  const standard = input['~standard'];
  if (standard?.version !== 1 || typeof standard.validate !== 'function') {
    throw new TypeError('Expected a Standard Schema v1 validator');
  }
  return standard.validate(value);
}
