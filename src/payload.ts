type Fence = { readonly open: number; readonly start: number } & (
  | { readonly end: undefined }
  | { readonly end: number; readonly close: number; readonly after: number }
);

export function findJsonFence(text: string): Fence | undefined {
  // Leave the line ending unconsumed so the next match can start there.
  const lines =
    /(?:^\ufeff?|(\r\n?|\n))[ \t]*(\x60{3,})([^\x60\r\n]*)(?=[\r\n]|$)/g;
  let open:
    { length: number; open: number; start: number; json: boolean } | undefined;
  for (let match = lines.exec(text); match; match = lines.exec(text)) {
    const length = (match[2] ?? '').length;
    const label = (match[3] ?? '').trim().toLowerCase();
    const marker = match.index + match[0].indexOf('\x60');
    const lineEnd = lines.lastIndex;
    const crlf =
      text.charAt(lineEnd) === '\r' && text.charAt(lineEnd + 1) === '\n';
    const after = Math.min(lineEnd + (crlf ? 2 : 1), text.length);
    if (open) {
      if (label !== '' || length < open.length) continue;
      if (open.json) {
        const end = match.index + (match[1]?.length ?? 0);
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
