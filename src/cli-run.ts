import { createReadStream } from 'node:fs';
import { createParser } from './index.js';
import type {
  JsonValue,
  RepairOptions,
  PartialSnapshot,
  RepairDiagnostic,
  RepairParserEvent,
} from './index.js';

const usage = 'Usage: jsonmend [--repair] [--ndjson] [--partial] [file|-]';

interface CliIO {
  readonly stdin: AsyncIterable<Uint8Array>;
  stdout(line: string): Promise<void>;
  stderr(line: string): Promise<void>;
}

export async function runCli(
  args: readonly string[],
  io: CliIO,
): Promise<number> {
  let repair = false;
  let partial = false;
  let ndjson = false;
  let file: string | undefined;
  let options = true;

  for (const arg of args) {
    if (options && arg === '--help') {
      await io.stdout(usage);
      return 0;
    }
    if (options && arg === '--repair') {
      repair = true;
    } else if (options && arg === '--partial') {
      partial = true;
    } else if (options && arg === '--ndjson') {
      ndjson = true;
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
  let value: JsonValue | undefined;
  const committed: (JsonValue | PartialSnapshot)[] = [];
  const diagnostics: RepairDiagnostic[] = [];
  const parserOptions: Pick<RepairOptions, 'framing' | 'partial' | 'onEvent'> =
    {
      framing: ndjson ? 'ndjson' : 'single',
      partial: partial ? 'snapshot' : 'off',
      onEvent(event: RepairParserEvent) {
        if (event.type === 'diagnostic') {
          diagnostics.push(event.diagnostic);
        } else if (event.type === 'partial' && event.mode === 'snapshot') {
          latest = event.snapshot;
        } else if (event.type === 'value') {
          if (!ndjson) {
            value = event.value;
            return;
          }
          if (!partial) committed.push(event.value);
          else if (latest) committed.push(latest);
          latest = undefined;
        }
      },
    };
  const parser = repair
    ? createParser({ ...parserOptions, mode: 'repair' })
    : createParser(parserOptions);

  async function flushDiagnostics(): Promise<void> {
    for (const diagnostic of diagnostics)
      await io.stderr(JSON.stringify(diagnostic));
    diagnostics.length = 0;
  }

  async function flushRecords(): Promise<void> {
    for (const record of committed) await io.stdout(JSON.stringify(record));
    committed.length = 0;
  }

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
      try {
        parser.write(chunk);
      } finally {
        await flushRecords();
        await flushDiagnostics();
      }
      await flushSnapshot();
    }
    try {
      parser.end();
    } finally {
      await flushRecords();
      await flushDiagnostics();
    }
    if (partial) await flushSnapshot();
    else if (!ndjson) await io.stdout(JSON.stringify(value));
    return 0;
  } catch (error) {
    await io.stderr(
      'jsonmend: ' + (error instanceof Error ? error.message : String(error)),
    );
    return 1;
  }
}
