import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const documents = [
  'README.md',
  'README.pt-BR.md',
  'docs/strict-json.md',
  'docs/repair.md',
  'docs/schemas.md',
  'docs/llm.md',
];

it.each(documents)('runs the JavaScript examples in %s', async (filename) => {
  const markdown = readFileSync(
    new URL('../' + filename, import.meta.url),
    'utf8',
  );
  const examples = [
    ...markdown.matchAll(/^\x60{3}js\r?\n([\s\S]*?)^\x60{3}$/gm),
  ];
  expect(examples).not.toHaveLength(0);
  // Node's data URL modules need an absolute URL to resolve a package import.
  const entry = new URL('../dist/index.js', import.meta.url).href;
  for (const [, source] of examples) {
    const schemaEntry = new URL('../dist/schema.js', import.meta.url).href;
    const example = (source ?? '')
      .replaceAll("from 'jsonmend'", 'from ' + JSON.stringify(entry))
      .replaceAll(
        "from 'jsonmend/schema'",
        'from ' + JSON.stringify(schemaEntry),
      )
      .replaceAll(
        "from 'jsonmend/llm'",
        'from ' +
          JSON.stringify(new URL('../dist/llm.js', import.meta.url).href),
      )
      .replaceAll(
        "from 'zod'",
        'from ' + JSON.stringify(import.meta.resolve('zod')),
      );
    const moduleUrl =
      'data:text/javascript;base64,' + Buffer.from(example).toString('base64');
    await import(/* @vite-ignore */ moduleUrl);
  }
});
