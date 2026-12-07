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
  const copied = new WeakMap<object, JsonValue>();
  const stack: {
    source: object;
    target: JsonValue[] | Record<string, JsonValue>;
    entries: Iterator<readonly [number | string, unknown], unknown>;
  }[] = [];

  function visit(entry: unknown): JsonValue {
    if (
      entry === null ||
      typeof entry === 'string' ||
      typeof entry === 'boolean' ||
      (typeof entry === 'number' && Number.isFinite(entry))
    )
      return entry;
    if (!isArray(entry) && !record(entry)) return fail('Expected JSON data');
    if (active.has(entry)) return fail('Cyclic JSON data');
    const known = copied.get(entry);
    if (known !== undefined) return known;

    const array = isArray(entry);
    const target: JsonValue[] | Record<string, JsonValue> = array ? [] : {};
    const entries = array ? entry.entries() : Object.entries(entry).values();
    active.add(entry);
    copied.set(entry, target);
    stack.push({ source: entry, target, entries });
    return target;
  }

  const root = visit(value);
  for (let frame = stack.at(-1); frame; frame = stack.at(-1)) {
    const member = frame.entries.next();
    if (member.done) {
      active.delete(frame.source);
      stack.pop();
      continue;
    }
    const [key, entry] = member.value;
    const child = visit(entry);
    if (Array.isArray(frame.target)) frame.target.push(child);
    else
      Object.defineProperty(frame.target, key, {
        value: child,
        enumerable: true,
      });
  }
  return root;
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
  for (const entry of nodes.values()) {
    if (checked.has(entry)) continue;
    const pending = [{ node: entry, from: entry, exit: false }];
    for (let step = pending.pop(); step; step = pending.pop()) {
      const { node, from, exit } = step;
      if (exit) {
        checking.delete(node);
        checked.add(node);
        continue;
      }
      if (checked.has(node)) continue;
      if (checking.has(node))
        throw new SchemaDefinitionError(
          paths.get(from) ?? '',
          '$ref',
          'Reference cycle at the same instance location',
        );
      checking.add(node);
      pending.push({ node, from, exit: true });
      if (node.not) pending.push({ node: node.not, from: node, exit: false });
      for (const group of [node.oneOf, node.anyOf, node.same]) {
        if (!group) continue;
        for (let i = group.length - 1; i >= 0; i--) {
          pending.push({ node: group[i] as Rule, from: node, exit: false });
        }
      }
    }
  }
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
  if (
    left === right ||
    left === null ||
    right === null ||
    typeof left !== 'object' ||
    typeof right !== 'object'
  )
    return left === right;
  const pairs: [JsonValue, JsonValue][] = [[left, right]];
  const compared = new WeakMap<object, WeakSet<object>>();
  for (let pair = pairs.pop(); pair; pair = pairs.pop()) {
    const [expected, received] = pair;
    if (expected === received) continue;
    if (
      expected === null ||
      received === null ||
      typeof expected !== 'object' ||
      typeof received !== 'object'
    )
      return false;

    let seen = compared.get(expected);
    if (seen?.has(received)) continue;
    if (!seen) compared.set(expected, (seen = new WeakSet()));
    seen.add(received);
    if (array(expected)) {
      if (!array(received) || expected.length !== received.length) return false;
      for (const [index, entry] of expected.entries()) {
        const other = received[index];
        if (other === undefined) return false;
        pairs.push([entry, other]);
      }
    } else {
      if (array(received)) return false;
      const entries = Object.entries(expected);
      if (entries.length !== Object.keys(received).length) return false;
      for (const [key, entry] of entries) {
        const other = received[key];
        if (other === undefined || !Object.hasOwn(received, key)) return false;
        pairs.push([entry, other]);
      }
    }
  }
  return true;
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
  // An explicit stack, so the depth checked is not bounded by the call stack.
  // Members are pushed in reverse to visit them in document order.
  const pending: (readonly [JsonValue, string])[] = [[value, path]];
  const seen = new WeakSet();
  for (let next = pending.pop(); next; next = pending.pop()) {
    const [current, at] = next;
    if (
      typeof current === 'bigint' ||
      (typeof current === 'number' && !Number.isFinite(current))
    )
      return issue(at, 'number');
    if (current !== null && typeof current === 'object') {
      if (seen.has(current)) continue;
      seen.add(current);
      const members = Object.entries<JsonValue>(current);
      for (let i = members.length - 1; i >= 0; i--) {
        const [key, entry] = members[i] as [string, JsonValue];
        pending.push([entry, at + segment(key)]);
      }
    }
  }
  return undefined;
}

type Outcome = SchemaIssue | null;
type CachedOutcome = {
  readonly at: string;
  readonly path: string;
  readonly keyword: string;
} | null;

// Applicators and references can reach the same rule and instance more than
// once. Cache both verdicts for containers, including frozen values checked
// on earlier streaming boundaries. Keep only the most recent scalar so a
// long stream of distinct scalar values does not fill a separate cache.
export class Validation {
  work = 0;
  private readonly containers = new WeakMap<
    Rule,
    WeakMap<object, CachedOutcome>
  >();
  private readonly scalars = new Map<Rule, CachedOutcome>();
  private scalar: JsonValue | undefined;

  reuse(rule: Rule, value: JsonValue, path: string): Outcome | undefined {
    const saved =
      value !== null && typeof value === 'object'
        ? this.containers.get(rule)?.get(value)
        : value === this.scalar
          ? this.scalars.get(rule)
          : undefined;
    if (!saved) return saved;
    return issue(
      saved.at === path ? saved.path : path + saved.path.slice(saved.at.length),
      saved.keyword,
    );
  }

  remember(rule: Rule, value: JsonValue, path: string, problem: Outcome): void {
    const cached = problem && {
      at: path,
      path: problem.path,
      keyword: problem.keyword,
    };
    if (value !== null && typeof value === 'object') {
      let instances = this.containers.get(rule);
      if (!instances) this.containers.set(rule, (instances = new WeakMap()));
      instances.set(value, cached);
    } else {
      if (this.scalar !== value) {
        this.scalar = value;
        this.scalars.clear();
      }
      this.scalars.set(rule, cached);
    }
  }
}

// Validation keeps its own stack of pending (rule, value) checks instead of
// recursing, so the depth it handles is bounded by memory, not by the call
// stack. Each check runs in this order and stops at its first issue: the
// local keywords, the array items or object members in document order, then
// the conjunct rules (`allOf` and `$ref`), `anyOf`, `oneOf`, and `not`.
const memberStage = 0;
const conjunctStage = 1;
const anyOfStage = 2;
const oneOfStage = 3;
const notStage = 4;
const doneStage = 5;

class Check {
  stage = memberStage;
  index = 0;
  matched = 0;
  // Whether the check started a subschema check whose outcome it has not
  // consumed yet, and for member checks, the rule and path of that member.
  waiting = false;
  child: Rule | undefined = undefined;
  childPath = '';

  constructor(
    readonly rule: Rule,
    readonly value: JsonValue,
    readonly path: string,
    readonly members: readonly (readonly [string, JsonValue])[] | undefined,
  ) {}
}

// Runs the keywords that do not need a subschema result. Returns an issue,
// null when the value already passes, or a Check for the remaining work.
function begin(
  rule: Rule,
  value: JsonValue,
  path: string,
): SchemaIssue | Check | null {
  const container =
    value !== null && typeof value === 'object' ? value : undefined;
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

  let members: (readonly [string, JsonValue])[] | undefined;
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
  } else if (value !== null && typeof value === 'object') {
    if (rule.required?.some((key) => !Object.hasOwn(value, key)))
      return issue(path, 'required');
    members = Object.entries(value);
  }
  if (
    !container &&
    rule.same.length === 0 &&
    !rule.anyOf &&
    !rule.oneOf &&
    !rule.not
  )
    return null;
  return new Check(rule, value, path, members);
}

function evaluate(
  rule: Rule,
  value: JsonValue,
  path: string,
  context: Validation,
): Outcome | Check {
  context.work++;
  const cached = context.reuse(rule, value, path);
  if (cached !== undefined) return cached;
  const result = begin(rule, value, path);
  if (!(result instanceof Check)) context.remember(rule, value, path, result);
  return result;
}

// Consumes the outcome of the subschema check that `check` last started, then
// starts its next one. Subschema checks that finish without work of their own
// are consumed in the same loop. Returns a new Check to run first, or the
// final outcome of `check`: an issue, or null when the value passes.
function advance(
  check: Check,
  outcome: Outcome,
  context: Validation,
): Outcome | Check {
  const { rule, value, path } = check;
  let result = outcome;
  for (;;) {
    if (check.waiting) {
      check.waiting = false;
      if (check.stage === memberStage) {
        const child = check.child;
        if (result) {
          if (child?.rejected && child === rule.items && !check.members)
            return issue(check.childPath, 'items');
          if (child?.rejected && child === rule.additional && check.members)
            return issue(check.childPath, 'additionalProperties');
          return result;
        }
      } else if (check.stage === conjunctStage) {
        if (result) return result;
      } else if (check.stage === anyOfStage) {
        if (!result) {
          check.stage = oneOfStage;
          check.index = 0;
        }
      } else if (check.stage === oneOfStage) {
        if (!result) check.matched++;
      } else {
        if (!result) return issue(path, 'not');
        check.stage = doneStage;
      }
    }

    let next: Rule | undefined;
    let nextValue = value;
    let nextPath = path;
    if (check.stage === memberStage) {
      const index = check.index++;
      if (check.members) {
        const member = check.members[index];
        if (member) {
          const [key, entry] = member;
          next = propertyRule(rule, key);
          nextValue = entry;
          nextPath = path + segment(key);
        } else check.stage = conjunctStage;
      } else if (array(value) && index < value.length) {
        next = itemRule(rule, index);
        nextValue = value[index] as JsonValue;
        nextPath = path + '/' + String(index);
      } else check.stage = conjunctStage;
      if (check.stage !== memberStage) check.index = 0;
      else if (!next) continue;
      check.child = next;
      check.childPath = nextPath;
    }
    if (check.stage === conjunctStage) {
      next = rule.same[check.index++];
      if (!next) {
        check.stage = anyOfStage;
        check.index = 0;
      }
    }
    if (check.stage === anyOfStage) {
      if (rule.anyOf) {
        next = rule.anyOf[check.index++];
        if (!next) return issue(path, 'anyOf');
      } else {
        check.stage = oneOfStage;
        check.index = 0;
      }
    }
    if (check.stage === oneOfStage) {
      if (rule.oneOf) {
        next = rule.oneOf[check.index++];
        if (!next) {
          if (check.matched !== 1) return issue(path, 'oneOf');
          check.stage = notStage;
        }
      } else check.stage = notStage;
    }
    if (check.stage === notStage) {
      next = rule.not;
      if (!next) check.stage = doneStage;
    }
    if (check.stage === doneStage) return null;
    if (!next) continue;

    check.waiting = true;
    const started = evaluate(next, nextValue, nextPath, context);
    if (started instanceof Check) return started;
    result = started;
  }
}

export function validateRule(
  rule: Rule,
  value: JsonValue,
  path: string,
  context = new Validation(),
): SchemaIssue | undefined {
  const first = evaluate(rule, value, path, context);
  if (!(first instanceof Check)) return first ?? undefined;
  const stack = [first];
  let outcome: Outcome = null;
  for (let check = stack.at(-1); check; check = stack.at(-1)) {
    const next = advance(check, outcome, context);
    if (next instanceof Check) {
      stack.push(next);
      outcome = null;
    } else {
      stack.pop();
      context.remember(check.rule, check.value, check.path, next);
      outcome = next;
    }
  }
  return outcome ?? undefined;
}
