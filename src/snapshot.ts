import type { JsonScalar, JsonValue, PartialSnapshot } from './types.js';

export interface Path {
  readonly parent: Path | undefined;
  readonly segment: string;
}

export function pointer(path: Path | undefined): string {
  const segments: string[] = [];
  for (let current = path; current; current = current.parent) {
    segments.push(current.segment.replaceAll('~', '~0').replaceAll('/', '~1'));
  }
  return segments.length === 0 ? '' : '/' + segments.reverse().join('/');
}

type MutableValue = JsonValue[] | Record<string, JsonValue>;
export type ViewNode = JsonScalar | Container;

interface Entry {
  readonly key: string;
  readonly node: ViewNode;
  readonly revision: number;
}

export class Container {
  readonly value: MutableValue;
  entries: Entry[] | undefined;
  closedAt = Infinity;

  constructor(kind: 'array' | 'object') {
    this.value = kind === 'array' ? [] : {};
  }
}

export function setMember(
  target: MutableValue,
  key: string,
  value: JsonValue,
): void {
  if (Array.isArray(target)) {
    target.push(value);
  } else {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
}

interface View {
  readonly value: JsonValue | undefined;
  readonly open: ReadonlySet<object>;
}

// Only open containers need reconstruction. A closed subtree is immutable
// and can be referenced by any snapshot taken at or after its close.
function materialize(root: ViewNode | undefined, revision: number): View {
  const open = new Set<MutableValue>();
  const work: { node: Container; target: MutableValue }[] = [];
  const create = (node: ViewNode): JsonValue => {
    if (!(node instanceof Container)) return node;
    if (node.closedAt <= revision) return node.value;
    const target: MutableValue = Array.isArray(node.value) ? [] : {};
    open.add(target);
    work.push({ node, target });
    return target;
  };

  const value = root === undefined ? undefined : create(root);
  for (const { node, target } of work) {
    const latest = new Map<string, ViewNode>();
    for (const entry of node.entries ?? []) {
      if (entry.revision > revision) break;
      latest.set(entry.key, entry.node);
    }
    for (const [key, child] of latest) setMember(target, key, create(child));
    Object.freeze(target);
  }
  return { value, open };
}

function completedPaths({ value, open }: View): readonly string[] {
  const paths: string[] = [];
  const work: { value: JsonValue; path: Path | undefined }[] = [];
  if (value !== undefined) work.push({ value, path: undefined });

  for (let entry = work.pop(); entry !== undefined; entry = work.pop()) {
    const node = entry.value;
    if (node === null || typeof node !== 'object') {
      paths.push(pointer(entry.path));
      continue;
    }
    if (!open.has(node)) paths.push(pointer(entry.path));
    const members = Object.entries<JsonValue>(node);
    for (const [segment, child] of members.reverse()) {
      work.push({ value: child, path: { parent: entry.path, segment } });
    }
  }
  return Object.freeze(paths);
}

export function snapshot(
  root: ViewNode | undefined,
  revision: number,
  active: Path | undefined | null,
): PartialSnapshot {
  let view: View | undefined;
  let completed: readonly string[] | undefined;
  let inProgress: readonly string[] | undefined;
  return Object.freeze({
    get value() {
      view ??= materialize(root, revision);
      return view.value;
    },
    get completed() {
      view ??= materialize(root, revision);
      completed ??= completedPaths(view);
      return completed;
    },
    get inProgress() {
      if (inProgress) return inProgress;
      const paths: string[] = [];
      // A null active path means all nodes are complete. Undefined is the root.
      for (let path = active; path !== null; path = path ? path.parent : null) {
        paths.push(pointer(path));
      }
      inProgress = Object.freeze(paths.reverse());
      return inProgress;
    },
  });
}
