import type {
  ParserCoercionDiagnostic,
  RepairDiagnostic,
  RepairOptions,
} from './types.js';

const quoteEnds = new Map([
  ['"', '"'],
  ["'", "'"],
  ['\u201c', '\u201d'],
  ['\u2018', '\u2019'],
]);

export const literalValues = new Map<string, boolean | null>([
  ['True', true],
  ['False', false],
  ['None', null],
  ['undefined', null],
  ['NaN', null],
  ['Infinity', null],
]);
const jsonWords = new Set(['true', 'false', 'null']);
const strictWordPattern = /true|false|null/y;
const wordPattern = /[A-Za-z_$][\w$]*/y;
const openerPattern = /[[{]/g;
const proseStartPattern = /\p{L}/uy;
const nonspacePattern = /[^ \t\r\n]/g;
const hexPattern = /^[\da-f]{4}$/i;

export function quoteEnd(char: string): string | undefined {
  return quoteEnds.get(char);
}

export function wordAt(text: string, offset: number): string | undefined {
  wordPattern.lastIndex = offset;
  return wordPattern.exec(text)?.[0];
}

export function strictWordAt(text: string, offset: number): string | undefined {
  strictWordPattern.lastIndex = offset;
  return strictWordPattern.exec(text)?.[0];
}

export function isJsonWord(word: string): boolean {
  return jsonWords.has(word);
}

export function valueStarts(char: string, word: string | undefined): boolean {
  return word !== undefined
    ? isJsonWord(word) || literalValues.has(word)
    : char === '{' ||
        char === '[' ||
        char === '-' ||
        (char >= '0' && char <= '9') ||
        quoteEnds.has(char);
}

export function openerAt(text: string, offset: number): number | undefined {
  openerPattern.lastIndex = offset;
  return openerPattern.exec(text)?.index;
}

export function startsProse(text: string, index: number): boolean {
  proseStartPattern.lastIndex = index;
  return proseStartPattern.test(text);
}

export function proseAt(
  text: string,
  start: number,
  end: number,
): number | undefined {
  nonspacePattern.lastIndex =
    start === 0 && text.startsWith('\ufeff') ? 1 : start;
  const index = nonspacePattern.exec(text)?.index;
  return index !== undefined && index < end ? index : undefined;
}

export function validEscape(
  text: string,
  offset: number,
  end: number,
): boolean {
  if (offset + 1 >= end) return false;
  const char = text.charAt(offset + 1);
  return char === 'u'
    ? offset + 6 <= end && hexPattern.test(text.slice(offset + 2, offset + 6))
    : '"\\/bfnrt'.includes(char);
}

export class RepairSource {
  readonly diagnostics: (RepairDiagnostic | ParserCoercionDiagnostic)[] = [];
  readonly literalPolicy: NonNullable<RepairOptions['literalPolicy']>;
  readonly onEvent: RepairOptions['onEvent'];
  truncated = false;
  offset = 0;
  line = 1;
  private readonly chunks: string[] = [];
  private tail = '';

  constructor(options: RepairOptions) {
    this.literalPolicy = options.literalPolicy ?? 'normalize';
    this.onEvent = options.onEvent;
  }

  append(char: string): void {
    this.tail += char;
    if (this.tail.length === 4096) {
      this.chunks.push(this.tail);
      this.tail = '';
    }
  }

  take(): string {
    this.chunks.push(this.tail);
    const text = this.chunks.join('');
    this.chunks.length = 0;
    this.tail = '';
    return text;
  }
}
