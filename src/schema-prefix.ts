import {
  issue,
  itemRule,
  kind,
  propertyRule,
  segment,
  validateRule,
} from './schema-rules.js';
import type { Kind, Rule, SchemaIssue, Validation } from './schema-rules.js';
import type { JsonValue } from './types.js';

interface Matches {
  candidates: readonly string[];
  checked: number;
}

class StringPrefix {
  private readonly units: string[] = [];
  private readonly matches = new WeakMap<readonly JsonValue[], Matches>();
  private length = 0;
  private high = false;

  append(unit: string): void {
    const code = unit.charCodeAt(0);
    if (!this.high || code < 0xdc00 || code > 0xdfff) this.length++;
    this.high = code >= 0xd800 && code <= 0xdbff;
    this.units.push(unit);
  }

  check(rule: Rule, path: string): SchemaIssue | undefined {
    if (rule.maxLength !== undefined && this.length > rule.maxLength)
      return issue(path, 'maxLength');
    if (rule.constants && !this.matchesPrefix(rule.constants))
      return issue(path, 'const');
    if (rule.enum && !this.matchesPrefix(rule.enum)) return issue(path, 'enum');
    return undefined;
  }

  private matchesPrefix(values: readonly JsonValue[]): boolean {
    let match = this.matches.get(values);
    if (!match) {
      match = {
        checked: 0,
        candidates: values.filter((entry) => typeof entry === 'string'),
      };
      this.matches.set(values, match);
    }
    while (match.candidates.length && match.checked < this.units.length) {
      const index = match.checked++;
      match.candidates = match.candidates.filter(
        (entry) => entry.charAt(index) === this.units[index],
      );
    }
    return match.candidates.length > 0;
  }
}

// A rule applies at one instance location and stays viable until a fact about
// that location rules it out. These facts cannot be undone: a token type, an
// overlong string prefix, a forbidden key, a completed array item. A rule fails
// when its own check fails, when an allOf or $ref conjunct fails, or when every
// anyOf or every oneOf branch fails. An array rule also fails when the rule for
// one of its items fails. Negation and branch interactions need the complete
// value and are left to the record check.
interface Frame {
  readonly kind: Kind;
  readonly path: string;
  readonly rules: readonly Rule[];
  readonly owners: ReadonlyMap<Rule, readonly Rule[]>;
  readonly failed: Map<Rule, SchemaIssue>;
  readonly strings: readonly Rule[];
  // Maps an item rule to the enclosing array rules that use it at this index.
  readonly items: ReadonlyMap<Rule, readonly Rule[]>;
  readonly parent: Frame | undefined;
  count: number;
}

function link(map: Map<Rule, Rule[]>, key: Rule, value: Rule): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

export class SchemaPrefix {
  private readonly frames: Frame[] = [];
  private string: StringPrefix | undefined;
  private readonly context: Validation = { work: 0, valid: new WeakMap() };

  constructor(
    private readonly root: Rule,
    private readonly coerce: boolean,
  ) {}

  get operations(): number {
    return this.context.work;
  }

  start(token: Kind | boolean | null): SchemaIssue | undefined {
    const type = typeof token === 'string' ? token : kind(token);
    const parent = this.frames.at(-1);
    let path = '';
    const seeds: Rule[] = [];
    const items = new Map<Rule, Rule[]>();
    let found: SchemaIssue | undefined;
    if (!parent) {
      seeds.push(this.root);
    } else if (parent.kind === 'array') {
      const index = parent.count++;
      path = parent.path + '/' + String(index);
      for (const rule of parent.rules) {
        found ??= this.fail(
          parent,
          rule,
          this.capacity(rule, parent.path, index),
        );
        const child = itemRule(rule, index);
        if (child) {
          seeds.push(child);
          link(items, child, rule);
        }
      }
    }
    // The last occurrence of an object key wins. A later member can replace
    // its entire value, so members of an open object have no lasting facts.
    const owners = new Map<Rule, Rule[]>();
    const rules: Rule[] = [];
    const seen = new Set<Rule>();
    for (let rule = seeds.pop(); rule; rule = seeds.pop()) {
      this.context.work++;
      if (seen.has(rule)) continue;
      seen.add(rule);
      rules.push(rule);
      for (const child of [
        ...rule.same,
        ...(rule.anyOf ?? []),
        ...(rule.oneOf ?? []),
      ]) {
        link(owners, child, rule);
        seeds.push(child);
      }
    }
    const frame: Frame = {
      kind: type,
      path,
      rules,
      owners,
      failed: new Map(),
      strings: rules.filter(
        (rule) =>
          type === 'string' &&
          (rule.maxLength !== undefined || rule.constants || rule.enum),
      ),
      items,
      parent: parent?.kind === 'array' ? parent : undefined,
      count: 0,
    };
    this.frames.push(frame);
    if (type === 'string') this.string = new StringPrefix();
    for (const rule of rules) {
      this.context.work++;
      let problem: SchemaIssue | undefined;
      if (rule.rejected) problem = issue(path, 'false');
      else if (typeof token !== 'string')
        problem = validateRule(rule, token, path, this.context);
      else if (this.coerce && type === 'string') problem = undefined;
      else if (
        rule.types &&
        !rule.types.includes(type) &&
        !(type === 'number' && rule.types.includes('integer'))
      )
        problem = issue(path, 'type');
      else if (
        rule.constants &&
        !rule.constants.some((entry) => kind(entry) === type)
      )
        problem = issue(path, 'const');
      else if (rule.enum && !rule.enum.some((entry) => kind(entry) === type))
        problem = issue(path, 'enum');
      found ??= this.fail(frame, rule, problem);
    }
    return found;
  }

  unit(unit: string): SchemaIssue | undefined {
    const frame = this.frames.at(-1);
    const prefix = this.string;
    if (this.coerce || !frame || !prefix) return undefined;
    prefix.append(unit);
    let found: SchemaIssue | undefined;
    for (const rule of frame.strings) {
      this.context.work++;
      if (!frame.failed.has(rule))
        found ??= this.fail(frame, rule, prefix.check(rule, frame.path));
    }
    return found;
  }

  key(key: string): SchemaIssue | undefined {
    const frame = this.frames.at(-1);
    if (!frame) return undefined;
    let found: SchemaIssue | undefined;
    for (const rule of frame.rules) {
      this.context.work++;
      if (propertyRule(rule, key)?.rejected)
        found ??= this.fail(
          frame,
          rule,
          issue(
            frame.path + segment(key),
            rule.fields?.has(key) ? 'false' : 'additionalProperties',
          ),
        );
    }
    return found;
  }

  comma(): SchemaIssue | undefined {
    const frame = this.frames.at(-1);
    if (!frame) return undefined;
    let found: SchemaIssue | undefined;
    for (const rule of frame.rules)
      found ??= this.fail(
        frame,
        rule,
        this.capacity(rule, frame.path, frame.count),
      );
    return found;
  }

  complete(value: JsonValue): SchemaIssue | undefined {
    this.string = undefined;
    const frame = this.frames.pop();
    if (this.coerce || !frame || this.frames.length === 0) return undefined;
    let found: SchemaIssue | undefined;
    for (const rule of frame.rules) {
      if (!frame.failed.has(rule))
        found ??= this.fail(
          frame,
          rule,
          validateRule(rule, value, frame.path, this.context),
        );
    }
    return found;
  }

  // Records a ruled-out rule and propagates the consequence to the rules that
  // contain it, up through enclosing arrays. A rule fails at most once per
  // frame, so the work per frame is bounded by the size of the schema rather
  // than by the nesting depth. Returns an issue once the root schema fails.
  private fail(
    frame: Frame,
    rule: Rule,
    problem: SchemaIssue | undefined,
  ): SchemaIssue | undefined {
    if (!problem) return undefined;
    const pending: [Frame, Rule, SchemaIssue][] = [[frame, rule, problem]];
    for (const [current, failed, reason] of pending) {
      this.context.work++;
      if (current.failed.has(failed)) continue;
      current.failed.set(failed, reason);
      if (current === this.frames[0] && failed === this.root) return reason;
      const gone = (branches: readonly Rule[] | undefined) =>
        branches?.includes(failed) === true &&
        branches.every((branch) => current.failed.has(branch));
      for (const owner of current.owners.get(failed) ?? []) {
        this.context.work++;
        if (owner.same.includes(failed)) pending.push([current, owner, reason]);
        else if (gone(owner.anyOf))
          pending.push([current, owner, issue(current.path, 'anyOf')]);
        else if (gone(owner.oneOf))
          pending.push([current, owner, issue(current.path, 'oneOf')]);
      }
      if (current.parent)
        for (const owner of current.items.get(failed) ?? [])
          pending.push([current.parent, owner, reason]);
    }
    return undefined;
  }

  private capacity(
    rule: Rule,
    path: string,
    index: number,
  ): SchemaIssue | undefined {
    this.context.work++;
    if (rule.maxItems !== undefined && index >= rule.maxItems)
      return issue(path, 'maxItems');
    const child = itemRule(rule, index);
    if (child?.rejected)
      return issue(path, child === rule.items ? 'items' : 'prefixItems');
    return undefined;
  }
}
