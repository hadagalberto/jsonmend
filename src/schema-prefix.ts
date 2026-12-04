import {
  issue,
  itemRule,
  kind,
  propertyRule,
  segment,
  validateRule,
} from './schema-rules.js';
import type { Kind, Rule, SchemaIssue } from './schema-rules.js';
import type { JsonValue } from './types.js';

type Probe = (rule: Rule) => SchemaIssue | undefined;
type Check = (probe: Probe) => SchemaIssue | undefined;

function possible(
  rule: Rule,
  path: string,
  probe: Probe,
): SchemaIssue | undefined {
  const failed = rule.rejected ? issue(path, 'false') : probe(rule);
  if (failed) return failed;
  for (const child of rule.same) {
    const failedChild = possible(child, path, probe);
    if (failedChild) return failedChild;
  }
  if (rule.anyOf?.every((child) => possible(child, path, probe)))
    return issue(path, 'anyOf');
  if (rule.oneOf?.every((child) => possible(child, path, probe)))
    return issue(path, 'oneOf');
  return undefined;
}

interface Frame {
  readonly kind: Kind;
  readonly path: string;
  readonly check: Check;
  count: number;
}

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

export class SchemaPrefix {
  private readonly frames: Frame[] = [];
  private string: StringPrefix | undefined;

  constructor(
    private readonly root: Rule,
    private readonly coerce: boolean,
  ) {}

  start(token: Kind | boolean | null): SchemaIssue | undefined {
    const type = typeof token === 'string' ? token : kind(token);
    const parent = this.frames.at(-1);
    let path = '';
    let check: Check;
    if (parent?.kind === 'array') {
      const index = parent.count++;
      path = parent.path + '/' + String(index);
      const childPath = path;
      check = (probe) =>
        parent.check((rule) => {
          const capacity = this.capacity(rule, parent.path, index);
          if (capacity) return capacity;
          const child = itemRule(rule, index);
          return child ? possible(child, childPath, probe) : undefined;
        });
    } else if (parent) {
      // The last occurrence of an object key wins. A later member can replace
      // its entire value, so no fact below this open object is irreversible.
      check = () => undefined;
    } else {
      check = (probe) => possible(this.root, '', probe);
    }
    this.frames.push({ kind: type, check, path, count: 0 });
    if (type === 'string') this.string = new StringPrefix();
    if (this.coerce && type === 'string') return undefined;
    if (typeof token !== 'string')
      return check((rule) => validateRule(rule, token, path));
    return check((rule) => {
      if (
        rule.types &&
        !rule.types.includes(type) &&
        !(type === 'number' && rule.types.includes('integer'))
      )
        return issue(path, 'type');
      if (
        rule.constants &&
        !rule.constants.some((entry) => kind(entry) === type)
      )
        return issue(path, 'const');
      if (rule.enum && !rule.enum.some((entry) => kind(entry) === type))
        return issue(path, 'enum');
      return undefined;
    });
  }

  unit(unit: string): SchemaIssue | undefined {
    const frame = this.frames.at(-1);
    const prefix = this.string;
    if (this.coerce || !frame || !prefix) return undefined;
    prefix.append(unit);
    return frame.check((rule) => prefix.check(rule, frame.path));
  }

  key(key: string): SchemaIssue | undefined {
    const frame = this.frames.at(-1);
    return frame?.check((rule) =>
      propertyRule(rule, key)?.rejected
        ? issue(
            frame.path + segment(key),
            rule.fields?.has(key) ? 'false' : 'additionalProperties',
          )
        : undefined,
    );
  }

  comma(): SchemaIssue | undefined {
    const frame = this.frames.at(-1);
    return frame?.check((rule) => this.capacity(rule, frame.path, frame.count));
  }

  complete(value: JsonValue): SchemaIssue | undefined {
    this.string = undefined;
    const frame = this.frames.pop();
    if (this.coerce || !frame || this.frames.length === 0) return undefined;
    return frame.check((rule) => validateRule(rule, value, frame.path));
  }

  private capacity(
    rule: Rule,
    path: string,
    index: number,
  ): SchemaIssue | undefined {
    if (rule.maxItems !== undefined && index >= rule.maxItems)
      return issue(path, 'maxItems');
    const child = itemRule(rule, index);
    if (child?.rejected)
      return issue(path, child === rule.items ? 'items' : 'prefixItems');
    return undefined;
  }
}
