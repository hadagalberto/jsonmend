#!/usr/bin/env node
import process from 'node:process';
import type { Writable } from 'node:stream';
import { runCli } from './cli-run.js';

function writeLine(stream: Writable, text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.write(text + '\n', (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

// A write failure also emits an error event, even when the callback receives it.
for (const output of [process.stdout, process.stderr]) {
  output.on('error', () => {
    process.exitCode = 1;
  });
}
try {
  process.exitCode = await runCli(process.argv.slice(2), {
    stdin: process.stdin as AsyncIterable<Uint8Array>,
    stdout: (line) => writeLine(process.stdout, line),
    stderr: (line) => writeLine(process.stderr, line),
  });
} catch {
  process.exitCode = 1;
}
