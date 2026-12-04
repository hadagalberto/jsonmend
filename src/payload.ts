interface Fence {
  readonly start: number;
  readonly end: number | undefined;
}

export function findJsonFence(text: string): Fence | undefined {
  // Leave the terminating LF unconsumed so the next match can start there.
  const lines = /(?:^\ufeff?|\n)[ \t]*(`{3,})([^`\r\n]*)\r?(?=\n|$)/g;
  let open: { length: number; start: number; json: boolean } | undefined;
  for (let match = lines.exec(text); match; match = lines.exec(text)) {
    const length = (match[1] ?? '').length;
    const label = (match[2] ?? '').trim().toLowerCase();
    if (open) {
      if (label !== '' || length < open.length) continue;
      if (open.json) {
        const end = match.index + (text.charAt(match.index) === '\n' ? 1 : 0);
        return { start: open.start, end };
      }
      open = undefined;
    } else {
      open = {
        length,
        start: Math.min(lines.lastIndex + 1, text.length),
        json: label === '' || label === 'json',
      };
    }
  }
  return open?.json ? { start: open.start, end: undefined } : undefined;
}
