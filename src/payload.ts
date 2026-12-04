type Fence = { readonly open: number; readonly start: number } & (
  | { readonly end: undefined }
  | { readonly end: number; readonly close: number; readonly after: number }
);

export function findJsonFence(text: string): Fence | undefined {
  // Leave the terminating LF unconsumed so the next match can start there.
  const lines = /(?:^\ufeff?|\n)[ \t]*(\x60{3,})([^\x60\r\n]*)\r?(?=\n|$)/g;
  let open:
    { length: number; open: number; start: number; json: boolean } | undefined;
  for (let match = lines.exec(text); match; match = lines.exec(text)) {
    const length = (match[1] ?? '').length;
    const label = (match[2] ?? '').trim().toLowerCase();
    const marker = match.index + match[0].indexOf('\x60');
    const after = Math.min(lines.lastIndex + 1, text.length);
    if (open) {
      if (label !== '' || length < open.length) continue;
      if (open.json) {
        const end = match.index + (text.charAt(match.index) === '\n' ? 1 : 0);
        return {
          open: open.open,
          start: open.start,
          end,
          close: marker,
          after,
        };
      }
      open = undefined;
    } else {
      open = {
        length,
        open: marker,
        start: after,
        json: label === '' || label === 'json',
      };
    }
  }
  return open?.json
    ? { open: open.open, start: open.start, end: undefined }
    : undefined;
}
