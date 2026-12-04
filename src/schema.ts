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

function coerce(
  value: JsonValue,
  inherited: readonly Rule[],
  path: string,
  diagnostics: CoercionDiagnostic[],
): JsonValue {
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
    const array: readonly JsonValue[] = value;
    const result = array.map((item, index) => {
      const matching = rules
        .map((rule) => itemRule(rule, index))
        .filter((rule) => rule !== undefined);
      return coerce(item, matching, path + '/' + String(index), diagnostics);
    });
    return result.some((item, i) => item !== array[i])
      ? Object.freeze(result)
      : value;
  } else if (value !== null && typeof value === 'object') {
    const entries = Object.entries<JsonValue>(value);
    let changed = false;
    for (const entry of entries) {
      const [name, current] = entry;
      const matching = rules
        .map((rule) => propertyRule(rule, name))
        .filter((rule) => rule !== undefined);
      const converted = coerce(
        current,
        matching,
        path + segment(name),
        diagnostics,
      );
      if (converted !== current) {
        changed = true;
        entry[1] = converted;
      }
    }
    if (changed) return Object.freeze(Object.fromEntries(entries));
  }
  return value;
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
