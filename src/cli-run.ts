import { createReadStream } from 'node:fs';
import { createParser } from './index.js';
import type { PartialSnapshot } from './index.js';

const usage = 'Usage: jsonmend [--partial] [file|-]';

interface CliIO {
  readonly stdin: AsyncIterable<Uint8Array>;
  stdout(line: string): Promise<void>;
  stderr(line: string): Promise<void>;
}

export async function runCli(
  args: readonly string[],
  io: CliIO,
): Promise<number> {
  let partial = false;
  let file: string | undefined;
  let options = true;

  for (const arg of args) {
    if (options && arg === '--help') {
      await io.stdout(usage);
      return 0;
    }
    if (options && arg === '--partial') {
      partial = true;
    } else if (options && arg === '--') {
      options = false;
    } else if (
      file !== undefined ||
      (options && arg.startsWith('-') && arg !== '-')
    ) {
      await io.stderr(usage);
      return 2;
    } else {
      file = arg;
    }
  }

  let latest: PartialSnapshot | undefined;
  const parser = createParser({
    partial: partial ? 'snapshot' : 'off',
    onEvent(event) {
      if (event.type === 'partial' && event.mode === 'snapshot')
        latest = event.snapshot;
    },
  });

  async function flushSnapshot(): Promise<void> {
    if (!latest) return;
    await io.stdout(JSON.stringify(latest));
    latest = undefined;
  }

  try {
    const source =
      file === undefined || file === '-'
        ? io.stdin
        : (createReadStream(file) as AsyncIterable<Uint8Array>);
    for await (const chunk of source) {
      parser.write(chunk);
      await flushSnapshot();
    }
    const value = parser.end();
    if (partial) await flushSnapshot();
    else await io.stdout(JSON.stringify(value));
    return 0;
  } catch (error) {
    await io.stderr(
      'jsonmend: ' + (error instanceof Error ? error.message : String(error)),
    );
    return 1;
  }
}
