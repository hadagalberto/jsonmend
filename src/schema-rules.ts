import { formats } from './schema-formats.js';
import type { JsonValue } from './types.js';

export class SchemaDefinitionError extends TypeError {
  override readonly name = 'SchemaDefinitionError';

  constructor(
    readonly path: string,
    readonly keyword: string,
    detail: string,
  ) {
    super(
      'Invalid schema at ' +
        (path || '<root>') +
        ', ' +
        keyword +
        ': ' +
        detail,
    );
  }
}

export interface SchemaIssue {
  readonly path: string;
  readonly keyword: string;
  readonly message: string;
}

export type Kind =
  'null' | 'boolean' | 'object' | 'array' | 'string' | 'number';
type InstanceType = Kind | 'integer';
const types: ReadonlySet<string> = new Set<InstanceType>([
  'null',
  'boolean',
  'object',
  'array',
  'string',
  'number',
  'integer',
]);

export interface Rule {
  readonly rejected?: true;
  types?: readonly InstanceType[];
  constants?: readonly JsonValue[];
  enum?: readonly JsonValue[];
  pattern?: RegExp;
  format?: (text: string) => boolean;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  multipleOf?: Decimal<bigint>;
  fields?: ReadonlyMap<string, Rule>;
  required?: readonly string[];
  additional?: Rule;
  prefixItems?: readonly Rule[];
  items?: Rule;
  readonly same: Rule[];
  anyOf?: readonly Rule[];
  oneOf?: readonly Rule[];
  not?: Rule;
}

export function segment(key: string): string {
  return '/' + key.replaceAll('~', '~0').replaceAll('/', '~1');
}

function record(value: unknown): value is Readonly<Record<string, unknown>> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}

function isArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function copyJson(
  value: unknown,
  fail: (message: string) => never,
  active: Set<object>,
): JsonValue {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  )
    return value;
  if (!isArray(value) && !record(value)) return fail('Expected JSON data');
  if (active.has(value)) return fail('Cyclic JSON data');
  active.add(value);
  const copy = isArray(value)
    ? Array.from(value, (entry) => copyJson(entry, fail, active))
    : Object.fromEntries(
        Object.entries(value).map(([key, entry]) => [
          key,
          copyJson(entry, fail, active),
        ]),
      );
  active.delete(value);
  return copy;
}

interface Decimal<Digits = string> {
  readonly digits: Digits;
  readonly exponent: number;
}

// Parse normalized decimal components without binary floating-point arithmetic.
export function decimal(text: string): Decimal {
  const [significand = '', power = '0'] = text.split(/e/i);
  const dot = significand.indexOf('.');
  const fraction = dot === -1 ? 0 : significand.length - dot - 1;
  const raw = significand.replace('.', '');
  const start = raw.search(/[1-9]/);
  if (start < 0) return { digits: '0', exponent: 0 };
  let end = raw.length;
  while (raw.charAt(end - 1) === '0') end--;
  const sign = raw.startsWith('-') ? '-' : '';
  return {
    digits: sign + raw.slice(start, end),
    exponent: Number(power) - fraction + raw.length - end,
  };
}

function divisible(value: number, divisor: Decimal<bigint>): boolean {
  const candidate = decimal(String(value));
  const digits = BigInt(candidate.digits);
  const difference = candidate.exponent - divisor.exponent;
  return difference >= 0
    ? (digits * 10n ** BigInt(difference)) % divisor.digits === 0n
    : digits % (divisor.digits * 10n ** BigInt(-difference)) === 0n;
}

const fragment = /^#(?:[a-z\d._~!$&'()*+,;=:@/?-]|%[\da-f]{2})*(?![\s\S])/i;

export function buildRules(source: unknown): Rule {
  const nodes = new Map<string, Rule>();
  const refs: { rule: Rule; path: string; target: string }[] = [];
  const active = new Set<object>();

  function read(value: unknown, path: string): Rule {
    if (typeof value === 'boolean') {
      const node: Rule = value ? { same: [] } : { rejected: true, same: [] };
      nodes.set(path, node);
      return node;
    }
    if (!record(value))
      throw new SchemaDefinitionError(
        path,
        'schema',
        'Expected a boolean or object',
      );
    if (active.has(value))
      throw new SchemaDefinitionError(
        path,
        'schema',
        'Use $ref for recursive schemas',
      );
    active.add(value);
    const node: Rule = { same: [] };
    nodes.set(path, node);
    for (const [key, argument] of Object.entries(value)) {
      const subpath = path + segment(key);
      const fail = (detail: string): never => {
        throw new SchemaDefinitionError(path, key, detail);
      };
      const subschema = () => read(argument, subpath);
      const list = () => {
        if (!isArray(argument) || argument.length === 0)
          return fail('Expected a nonempty schema array');
        return Array.from(argument, (entry, index) =>
          read(entry, subpath + '/' + String(index)),
        );
      };
      switch (key) {
        case '$schema':
          if (
            path !== '' ||
            argument !== 'https://json-schema.org/draft/2020-12/schema'
          )
            fail('Expected the root draft 2020-12 dialect');
          break;
        case '$ref': {
          if (typeof argument !== 'string' || !fragment.test(argument))
            return fail('Expected a local JSON Pointer reference');
          let target: string;
          try {
            target = decodeURIComponent(argument.slice(1));
          } catch {
            return fail('Invalid URI fragment encoding');
          }
          if (
            (target !== '' && !target.startsWith('/')) ||
            /~(?![01])/.test(target)
          )
            return fail('Invalid JSON Pointer');
          refs.push({ rule: node, path, target });
          break;
        }
        case '$defs':
        case 'properties': {
          if (!record(argument))
            return fail('Expected an object of subschemas');
          const children = new Map(
            Object.entries(argument).map(([name, entry]) => [
              name,
              read(entry, subpath + segment(name)),
            ]),
          );
          if (key === 'properties') node.fields = children;
          break;
        }
        case 'type': {
          const names = isArray(argument) ? Array.from(argument) : [argument];
          if (
            !names.length ||
            !names.every(
              (name): name is InstanceType =>
                typeof name === 'string' && types.has(name),
            ) ||
            new Set(names).size !== names.length
          )
            return fail('Expected distinct JSON Schema type names');
          node.types = names;
          break;
        }
        case 'required': {
          if (!isArray(argument))
            return fail('Expected distinct property names');
          const names = Array.from(argument);
          if (
            !names.every((entry) => typeof entry === 'string') ||
            new Set(names).size !== names.length
          )
            return fail('Expected distinct property names');
          node.required = names;
          break;
        }
        case 'const':
          node.constants = [copyJson(argument, fail, active)];
          break;
        case 'enum':
          if (!isArray(argument))
            return fail('Expected an array of JSON values');
          node.enum = Array.from(argument, (entry) =>
            copyJson(entry, fail, active),
          );
          break;
        case 'pattern':
          if (typeof argument !== 'string')
            return fail('Expected a regular expression string');
          try {
            node.pattern = new RegExp(argument, 'u');
          } catch {
            return fail('Invalid ECMAScript Unicode regular expression');
          }
          break;
        case 'format': {
          const format =
            typeof argument === 'string' ? formats.get(argument) : undefined;
          if (!format) return fail('Unsupported format');
          node.format = format;
          break;
        }
        case 'minLength':
        case 'maxLength':
        case 'minItems':
        case 'maxItems':
          if (
            typeof argument !== 'number' ||
            !Number.isInteger(argument) ||
            argument < 0
          )
            return fail('Expected a nonnegative integer');
          node[key] = argument;
          break;
        case 'minimum':
        case 'maximum':
        case 'exclusiveMinimum':
        case 'exclusiveMaximum':
        case 'multipleOf':
          if (typeof argument !== 'number' || !Number.isFinite(argument))
            return fail('Expected a finite number');
          if (key === 'multipleOf') {
            if (argument <= 0) return fail('Expected a positive number');
            const divisor = decimal(String(argument));
            node.multipleOf = {
              digits: BigInt(divisor.digits),
              exponent: divisor.exponent,
            };
          } else {
            node[key] = argument;
          }
          break;
        case 'items':
          node.items = subschema();
          break;
        case 'additionalProperties':
          node.additional = subschema();
          break;
        case 'not':
          node.not = subschema();
          break;
        case 'prefixItems':
          node.prefixItems = list();
          break;
        case 'anyOf':
          node.anyOf = list();
          break;
        case 'oneOf':
          node.oneOf = list();
          break;
        case 'allOf':
          for (const child of list()) node.same.push(child);
          break;
        // Annotations never affect validity (core §8.3 and §7.7, validation §9). Only
        // their meta-schema argument types are checked. Their values are not
        // subschemas, so references cannot point into them.
        case '$comment':
        case 'title':
        case 'description':
          if (typeof argument !== 'string') return fail('Expected a string');
          break;
        case 'deprecated':
        case 'readOnly':
        case 'writeOnly':
          if (typeof argument !== 'boolean') return fail('Expected a boolean');
          break;
        case 'examples':
          if (!isArray(argument)) return fail('Expected an array');
          copyJson(argument, fail, active);
          break;
        case 'default':
          copyJson(argument, fail, active);
          break;
        default:
          fail('Unsupported keyword');
      }
    }
    active.delete(value);
    return node;
  }

  const root = read(source, '');
  for (const { rule, path, target } of refs) {
    const referred = nodes.get(target);
    if (!referred)
      throw new SchemaDefinitionError(
        path,
        '$ref',
        'Reference must point to a schema',
      );
    rule.same.push(referred);
  }

  // A cycle across applicators at the same instance location has no progress.
  // Moving to a child instance through an object or array permits recursion.
  const checked = new Set<Rule>();
  const checking = new Set<Rule>();
  const paths = new Map(Array.from(nodes, ([path, rule]) => [rule, path]));
  function check(node: Rule, from: Rule): void {
    if (checked.has(node)) return;
    if (checking.has(node))
      throw new SchemaDefinitionError(
        paths.get(from) ?? '',
        '$ref',
        'Reference cycle at the same instance location',
      );
    checking.add(node);
    for (const child of node.same) check(child, node);
    for (const child of node.anyOf ?? []) check(child, node);
    for (const child of node.oneOf ?? []) check(child, node);
    if (node.not) check(node.not, node);
    checking.delete(node);
    checked.add(node);
  }
  for (const node of nodes.values()) check(node, node);
  return root;
}

export function kind(value: JsonValue): Kind {
  if (value === null) return 'null';
  if (typeof value === 'bigint') return 'number';
  if (Array.isArray(value)) return 'array';
  return typeof value as Exclude<Kind, 'array' | 'null'>;
}

function array(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value);
}

export function equal(left: JsonValue, right: JsonValue): boolean {
  if (left === right) return true;
  if (
    left === null ||
    right === null ||
    typeof left !== 'object' ||
    typeof right !== 'object'
  )
    return false;
  if (array(left))
    return (
      array(right) &&
      left.length === right.length &&
      left.every((item, i) => {
        const other = right[i];
        return other !== undefined && equal(item, other);
      })
    );
  if (array(right)) return false;
  const entries = Object.entries(left);
  return (
    entries.length === Object.keys(right).length &&
    entries.every(([key, entry]) => {
      const other = right[key];
      return (
        Object.hasOwn(right, key) && other !== undefined && equal(entry, other)
      );
    })
  );
}

export function itemRule(rule: Rule, index: number): Rule | undefined {
  return rule.prefixItems?.[index] ?? rule.items;
}

export function propertyRule(rule: Rule, key: string): Rule | undefined {
  return rule.fields?.get(key) ?? rule.additional;
}

export function issue(path: string, keyword: string): SchemaIssue {
  return {
    path,
    keyword,
    message: 'Value violates ' + keyword + ' at ' + (path || '<root>'),
  };
}

export function checkNumbers(
  value: JsonValue,
  path: string,
): SchemaIssue | undefined {
  if (
    typeof value === 'bigint' ||
    (typeof value === 'number' && !Number.isFinite(value))
  )
    return issue(path, 'number');
  if (value !== null && typeof value === 'object') {
    for (const [key, entry] of Object.entries<JsonValue>(value)) {
      const invalid = checkNumbers(entry, path + segment(key));
      if (invalid) return invalid;
    }
  }
  return undefined;
}

// Streaming checks validate deeply frozen parser values. A record of valid
// (rule, container) pairs lets an enclosing container reuse its children's
// results instead of revalidating each subtree at every enclosing close.
export interface Validation {
  work: number;
  readonly valid: WeakMap<object, WeakSet<Rule>>;
}

// Validation recurses once per nesting level, so it is one function with
// plain loops: every extra frame per level lowers the depth that fits on the
// stack. The only successful exit is the final return.
export function validateRule(
  rule: Rule,
  value: JsonValue,
  path: string,
  context?: Validation,
): SchemaIssue | undefined {
  const container =
    context && value !== null && typeof value === 'object' ? value : undefined;
  if (context) {
    context.work++;
    if (container && context.valid.get(container)?.has(rule)) return undefined;
  }
  if (rule.rejected) return issue(path, 'false');
  const valueKind = kind(value);
  if (
    typeof value === 'bigint' ||
    (typeof value === 'number' && !Number.isFinite(value))
  )
    return issue(path, 'number');
  if (
    rule.types &&
    !rule.types.includes(valueKind) &&
    !(
      rule.types.includes('integer') &&
      typeof value === 'number' &&
      Number.isInteger(value)
    )
  )
    return issue(path, 'type');
  if (rule.constants && !rule.constants.some((entry) => equal(entry, value)))
    return issue(path, 'const');
  if (rule.enum && !rule.enum.some((entry) => equal(entry, value)))
    return issue(path, 'enum');

  if (typeof value === 'number') {
    if (rule.minimum !== undefined && value < rule.minimum)
      return issue(path, 'minimum');
    if (rule.maximum !== undefined && value > rule.maximum)
      return issue(path, 'maximum');
    if (rule.exclusiveMinimum !== undefined && value <= rule.exclusiveMinimum)
      return issue(path, 'exclusiveMinimum');
    if (rule.exclusiveMaximum !== undefined && value >= rule.exclusiveMaximum)
      return issue(path, 'exclusiveMaximum');
    if (rule.multipleOf && !divisible(value, rule.multipleOf))
      return issue(path, 'multipleOf');
  } else if (typeof value === 'string') {
    if (rule.minLength !== undefined || rule.maxLength !== undefined) {
      let length = 0;
      for (let i = 0; i < value.length; i++, length++) {
        if ((value.codePointAt(i) ?? 0) > 0xffff) i++;
      }
      if (rule.minLength !== undefined && length < rule.minLength)
        return issue(path, 'minLength');
      if (rule.maxLength !== undefined && length > rule.maxLength)
        return issue(path, 'maxLength');
    }
    if (rule.pattern && !rule.pattern.test(value))
      return issue(path, 'pattern');
    if (rule.format && !rule.format(value)) return issue(path, 'format');
  } else if (array(value)) {
    if (rule.minItems !== undefined && value.length < rule.minItems)
      return issue(path, 'minItems');
    if (rule.maxItems !== undefined && value.length > rule.maxItems)
      return issue(path, 'maxItems');
    for (const [index, entry] of value.entries()) {
      const child = itemRule(rule, index);
      if (!child) continue;
      const childPath = path + '/' + String(index);
      const problem = validateRule(child, entry, childPath, context);
      if (problem)
        return child.rejected && child === rule.items
          ? issue(childPath, 'items')
          : problem;
    }
  } else if (value !== null && typeof value === 'object') {
    if (rule.required?.some((key) => !Object.hasOwn(value, key)))
      return issue(path, 'required');
    for (const [key, entry] of Object.entries(value)) {
      const child = propertyRule(rule, key);
      if (!child) continue;
      const childPath = path + segment(key);
      const problem = validateRule(child, entry, childPath, context);
      if (problem)
        return child.rejected && child === rule.additional
          ? issue(childPath, 'additionalProperties')
          : problem;
    }
  }
  for (const child of rule.same) {
    const problem = validateRule(child, value, path, context);
    if (problem) return problem;
  }
  if (rule.anyOf) {
    let matched = false;
    for (const child of rule.anyOf)
      if (!validateRule(child, value, path, context)) {
        matched = true;
        break;
      }
    if (!matched) return issue(path, 'anyOf');
  }
  if (rule.oneOf) {
    let matched = 0;
    for (const child of rule.oneOf)
      if (!validateRule(child, value, path, context)) matched++;
    if (matched !== 1) return issue(path, 'oneOf');
  }
  if (rule.not && !validateRule(rule.not, value, path, context))
    return issue(path, 'not');
  if (context && container) {
    let valid = context.valid.get(container);
    if (!valid) context.valid.set(container, (valid = new WeakSet()));
    valid.add(rule);
  }
  return undefined;
}
