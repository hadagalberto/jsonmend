import { spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { runCli } from '../src/cli-run.js';

const cli = fileURLToPath(new URL('../dist/cli.mjs', import.meta.url));
const encoder = new TextEncoder();

async function run(args: string[], ...inputs: (string | Uint8Array)[]) {
  const out: string[] = [];
  const err: string[] = [];
  const status = await runCli(args, {
    stdin: Readable.from(
      inputs.map((input) =>
        typeof input === 'string' ? encoder.encode(input) : input,
      ),
    ) as AsyncIterable<Uint8Array>,
    stdout: (line) => {
      out.push(line);
      return Promise.resolve();
    },
    stderr: (line) => {
      err.push(line);
      return Promise.resolve();
    },
  });
  return { status, stdout: out, stderr: err };
}

it('runs the built package bin with a bounded subprocess', () => {
  const result = spawnSync(process.execPath, [cli, '-'], {
    input: ' [1, null] ',
    timeout: 5_000,
    maxBuffer: 64 * 1024,
    encoding: 'utf8',
  });
  expect(result.error).toBeUndefined();
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
  expect(result.stdout).toBe('[1,null]\n');
});

it('runs the built package bin in NDJSON mode', () => {
  const result = spawnSync(process.execPath, [cli, '--ndjson', '-'], {
    input: '{"n":1}\r\n [false] \nnull',
    timeout: 5_000,
    maxBuffer: 64 * 1024,
    encoding: 'utf8',
  });
  expect(result.error).toBeUndefined();
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
  expect(result.stdout).toBe('{"n":1}\n[false]\nnull\n');
});

it('normalizes JSON from stdin and a file', async () => {
  const source = ' { "x" : [ true, null, -3 ] } ';
  // Independent normalization from built-in JSON.parse and JSON.stringify.
  expect(await run(['-'], source)).toEqual({
    status: 0,
    stdout: [JSON.stringify(JSON.parse(source))],
    stderr: [],
  });
  const file = new URL(
    './fixtures/JSONTestSuite/test_parsing/y_array_empty.json',
    import.meta.url,
  );
  expect((await run(['--', fileURLToPath(file)])).stdout).toEqual(['[]']);
  expect((await run([], '1e400')).stdout).toEqual(['null']);
});

it('writes snapshot JSON lines for each input chunk and at EOF when needed', async () => {
  const result = await run(['--partial'], '[true,', ' 2]');
  expect(result.status).toBe(0);
  expect(result.stderr).toEqual([]);
  expect(result.stdout.map((line) => JSON.parse(line) as unknown)).toEqual([
    { value: [true], completed: ['/0'], inProgress: [''] },
    { value: [true, 2], completed: ['', '/0', '/1'], inProgress: [] },
  ]);
  const number = await run(['--partial'], '42');
  expect(number.stdout.map((line) => JSON.parse(line) as unknown)).toEqual([
    { completed: [], inProgress: [''] },
    { value: 42, completed: [''], inProgress: [] },
  ]);
});

it('normalizes NDJSON and preserves completed lines before a later parse error', async () => {
  expect(await run(['--ndjson'], '{"x": 1}\r', '\n\ntrue\n42')).toEqual({
    status: 0,
    stdout: ['{"x":1}', 'true', '42'],
    stderr: [],
  });
  expect(await run(['--ndjson'], '{}\n[1,]\n[]\n')).toEqual({
    status: 1,
    stdout: ['{}'],
    stderr: [expect.stringContaining('line 2, column 4')],
  });
  expect(await run(['--ndjson'], '\r\n')).toEqual({
    status: 0,
    stdout: [],
    stderr: [],
  });
});

it('prints each NDJSON record snapshot even when multiple records share one chunk', async () => {
  expect(await run(['--ndjson', '--partial'], '{}\n[true]\r', '\n4')).toEqual({
    status: 0,
    stdout: [
      '{"value":{},"completed":[""],"inProgress":[]}',
      '{"value":[true],"completed":["","/0"],"inProgress":[]}',
      '{"completed":[],"inProgress":[""]}',
      '{"value":4,"completed":[""],"inProgress":[]}',
    ],
    stderr: [],
  });
});

it('reports malformed JSON and UTF-8 on stderr', async () => {
  for (const input of ['[\n  1,]', Uint8Array.of(0x22, 0xc0, 0xaf, 0x22)]) {
    const result = await run([], input);
    expect(result.status).toBe(1);
    expect(result.stdout).toEqual([]);
    expect(result.stderr[0]).toMatch(
      /jsonmend: .*line 2, column 5|jsonmend: Invalid UTF-8/,
    );
  }
  const partial = await run(['--partial'], '[true,', ']');
  expect(partial.status).toBe(1);
  expect(partial.stdout).toHaveLength(1);
});

it('reports usage and file errors and supports help', async () => {
  expect(await run(['--unknown'])).toMatchObject({
    status: 2,
    stdout: [],
    stderr: [expect.stringContaining('Usage')],
  });
  expect((await run(['one.json', 'two.json'])).status).toBe(2);
  expect(await run(['--help'])).toMatchObject({
    status: 0,
    stdout: [expect.stringContaining('Usage')],
    stderr: [],
  });
  expect(await run(['synthetic-file-does-not-exist.json'])).toMatchObject({
    status: 1,
    stdout: [],
    stderr: [expect.stringContaining('ENOENT')],
  });
});

it('runs the built CLI with repair and writes diagnostics to stderr', () => {
  const result = spawnSync(process.execPath, [cli, '--repair'], {
    input: "Answer: {ready: ['ok', True,]",
    timeout: 5_000,
    maxBuffer: 64 * 1024,
    encoding: 'utf8',
  });
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  expect(result.stdout).toBe('{"ready":["ok",true]}\n');
  const diagnostics: unknown[] = result.stderr
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as unknown);
  expect(diagnostics).toEqual([
    {
      kind: 'prose',
      offset: 0,
      message: 'Ignored text outside the JSON payload',
    },
    { kind: 'unquoted-key', offset: 9, message: 'Quoted an object key' },
    { kind: 'quotes', offset: 17, message: 'Normalized a string delimiter' },
    { kind: 'literal', offset: 23, message: 'Normalized a non-JSON literal' },
    { kind: 'trailing-comma', offset: 27, message: 'Removed a trailing comma' },
    { kind: 'truncated', offset: 29, message: 'Closed an unfinished object' },
  ]);
});

it('combines repair with NDJSON and partial output', async () => {
  expect(
    await run(
      ['--repair', '--ndjson', '--partial'],
      '{a:True,}\n',
      "['one']\n",
    ),
  ).toMatchObject({
    status: 0,
    stdout: [
      '{"value":{"a":true},"completed":["","/a"],"inProgress":[]}',
      '{"value":["one"],"completed":["","/0"],"inProgress":[]}',
    ],
    stderr: [
      expect.stringContaining('"kind":"unquoted-key"'),
      expect.stringContaining('"kind":"literal"'),
      expect.stringContaining('"kind":"trailing-comma"'),
      expect.stringContaining('"kind":"quotes"'),
    ],
  });
  expect(await run(['--repair', '--ndjson'], '{a:1}\n', '{bad:')).toMatchObject(
    {
      status: 1,
      stdout: ['{"a":1}'],
      stderr: [
        expect.stringContaining('"kind":"unquoted-key"'),
        expect.stringContaining('"kind":"unquoted-key"'),
        expect.stringContaining('Unexpected end of JSON input'),
      ],
    },
  );
  expect(await run(['--repair', '--partial'], '[True')).toMatchObject({
    status: 0,
    stdout: ['{"value":[true],"completed":["","/0"],"inProgress":[]}'],
    stderr: [
      expect.stringContaining('"kind":"literal"'),
      expect.stringContaining('"kind":"truncated"'),
    ],
  });
});
const fixture = (name: string) =>
  fileURLToPath(new URL('./fixtures/' + name, import.meta.url));
const schemaPath = fixture('cli-schema.json');

function runBin(args: string[], input?: string) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    input,
    timeout: 5_000,
    maxBuffer: 64 * 1024,
    encoding: 'utf8',
  });
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  return result;
}

it('validates repaired records with a schema in the built CLI', () => {
  // Draft 2020-12 permits 2 for an integer property, but rejects the string
  // "3". additionalProperties:false also rules out the injected member.
  // https://json-schema.org/draft/2020-12/json-schema-validation
  // https://json-schema.org/draft/2020-12/json-schema-core
  const args = ['--repair', '--schema', schemaPath, '--ndjson', '--partial'];
  const valid = runBin(args, '{n: 2,}\n');
  expect(valid.status).toBe(0);
  expect(valid.stdout).toBe(
    '{"value":{"n":2},"completed":["","/n"],"inProgress":[]}\n',
  );
  expect(valid.stderr).toContain('"kind":"trailing-comma"');

  for (const invalid of ['{n: "3"}', '{n: 3, __proto__: {inserted: true}}']) {
    const result = runBin(args, '{n: 2}\n' + invalid + '\n{n: 4}\n');
    expect(result.status).toBe(1);
    expect(result.stdout).toBe(
      '{"value":{"n":2},"completed":["","/n"],"inProgress":[]}\n',
    );
    expect(result.stderr).toMatch(/jsonmend: .*line 2/);
  }
});

it('loads files, rejects malformed schema files, and reports schema usage errors', () => {
  const data = fixture('JSONTestSuite/test_parsing/y_array_empty.json');
  expect(runBin([data]).stdout).toBe('[]\n');
  expect(runBin([data, '--schema', schemaPath]).status).toBe(1);

  for (const [filename, diagnostic] of [
    ['cli-invalid-schema.json', /jsonmend: .*line 1/],
    ['cli-unsupported-schema.json', /unevaluatedProperties/],
    ['cli-absent-schema.json', /ENOENT/],
  ] as const) {
    const result = runBin(['--schema', fixture(filename)], '{}');
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toMatch(diagnostic);
  }
  for (const args of [
    ['--schema'],
    ['--schema', '--partial'],
    ['--schema', schemaPath, '--schema', schemaPath],
  ]) {
    const result = runBin(args, '{}');
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Usage');
  }
  expect(runBin(['--help']).stdout).toContain('--schema');
});

it('validates stdin with a schema and fails before writing data for a bad schema', async () => {
  expect(await run(['--schema', schemaPath], '{"n":7}')).toEqual({
    status: 0,
    stdout: ['{"n":7}'],
    stderr: [],
  });
  expect(await run(['--schema', schemaPath], '{"n":7.5}')).toMatchObject({
    status: 1,
    stdout: [],
    stderr: [expect.stringMatching(/type.*\/n/)],
  });
  expect(
    await run(['--schema', fixture('cli-invalid-schema.json')], '{"n":7}'),
  ).toMatchObject({
    status: 1,
    stdout: [],
  });
  expect(await run(['--schema', ''], '{}')).toMatchObject({
    status: 2,
    stdout: [],
  });
});
