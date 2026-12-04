import assert from 'node:assert/strict';
import console from 'node:console';
import { Buffer } from 'node:buffer';
import { arch, cpus, platform } from 'node:os';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { jsonrepair } from 'jsonrepair';
import { parse as parsePartial } from 'partial-json';
import { createParser } from 'jsonmend';

if (process.env.JSONMEND_BENCHMARK !== '1') {
  console.log('Set JSONMEND_BENCHMARK=1 to measure throughput.');
} else {
  const expected = Array.from({ length: 200 }, (_, index) => ({
    tile: index,
    active: index % 2 === 0,
    label: 'synthetic tile ' + index,
    point: [index, -index || 0],
  }));
  const strict = JSON.stringify(expected);
  const repair =
    '[' +
    expected
      .map(
        ({ tile, active, label, point }) =>
          '{tile:' +
          tile +
          ',active:' +
          (active ? 'True' : 'False') +
          ",label:'" +
          label +
          "',point:" +
          JSON.stringify(point) +
          ',}',
      )
      .join(',') +
    ']';
  const chunkSize = 256;
  const chunks = (input) =>
    Array.from({ length: Math.ceil(input.length / chunkSize) }, (_, index) =>
      input.slice(index * chunkSize, (index + 1) * chunkSize),
    );
  const strictChunks = chunks(strict);
  const repairChunks = chunks(repair);

  function parseStrict() {
    const parser = createParser();
    for (const chunk of strictChunks) parser.write(chunk);
    return parser.end();
  }

  function parseRepair() {
    const parser = createParser({ mode: 'repair' });
    for (const chunk of repairChunks) parser.write(chunk);
    return parser.end().value;
  }

  function parseSnapshots() {
    let latest;
    let preview;
    const parser = createParser({
      partial: 'snapshot',
      onEvent(event) {
        if (event.type === 'partial') latest = event.snapshot;
      },
    });
    for (const chunk of strictChunks) {
      parser.write(chunk);
      preview = latest.value;
    }
    return [parser.end(), preview];
  }

  function parsePrefixes() {
    let prefix = '';
    let preview;
    for (const chunk of strictChunks) {
      prefix += chunk;
      preview = parsePartial(prefix);
    }
    return preview;
  }

  const cases = [
    ['JSON.parse', strict, () => JSON.parse(strict), expected],
    ['jsonmend strict', strict, parseStrict, expected],
    ['jsonmend repair', repair, parseRepair, expected],
    [
      'jsonrepair + JSON.parse',
      repair,
      () => JSON.parse(jsonrepair(repair)),
      expected,
    ],
    ['jsonmend snapshots', strict, parseSnapshots, [expected, expected]],
    ['partial-json prefixes', strict, parsePrefixes, expected],
  ];

  const samples = 5;
  const iterations = 25;

  console.log(
    process.version + ' ' + platform() + '/' + arch() + ' ' + cpus()[0]?.model,
  );
  console.log(
    'Strict and repair bytes: ' +
      Buffer.byteLength(strict) +
      ', ' +
      Buffer.byteLength(repair),
  );
  console.log(samples + ' samples of ' + iterations + ' iterations each');
  for (const [label, input, run, reference] of cases) {
    assert.deepEqual(run(), reference);
    for (let warmup = 0; warmup < 5; warmup++) run();
    const elapsed = Array.from({ length: samples }, () => {
      const start = performance.now();
      for (let iteration = 0; iteration < iterations; iteration++) run();
      return performance.now() - start;
    }).sort((a, b) => a - b);
    const seconds = elapsed[Math.floor(samples / 2)] / 1000;
    const rate =
      (iterations * Buffer.byteLength(input)) / (seconds * 1_000_000);
    console.log(label.padEnd(25) + rate.toFixed(2) + ' MB/s');
  }
}
