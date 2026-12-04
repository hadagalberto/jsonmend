import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const root = fileURLToPath(new URL('../', import.meta.url));
const guides = readdirSync(join(root, 'docs'), {
  recursive: true,
  withFileTypes: true,
})
  .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
  .map((entry) => relative(root, join(entry.parentPath, entry.name)));
const readmes = ['README.md', 'README.pt-BR.md'];

for (const filename of [
  ...readmes,
  'CHANGELOG.md',
  'CONTRIBUTING.md',
  ...guides,
]) {
  const markdown = readFileSync(join(root, filename), 'utf8');
  const examples = [
    ...markdown.matchAll(
      /^ {0,3}(\x60{3,}|~{3,})([^\r\n]*)\r?\n([\s\S]*?)^ {0,3}\1[ \t]*$/gm,
    ),
  ];
  const fenceCount = [...markdown.matchAll(/^ {0,3}(?:\x60{3,}|~{3,})/gm)]
    .length;
  if (fenceCount !== 0 || readmes.includes(filename)) {
    it(filename + ' has complete executable code fences', () => {
      expect(examples.length).toBeGreaterThan(0);
      expect(examples).toHaveLength(fenceCount / 2);
      for (const [, , language] of examples) {
        expect(language?.trim()).toBe('js');
      }
    });
  }
  for (const [index, [, , , source]] of examples.entries()) {
    it('runs ' + filename + ' example ' + String(index + 1), async () => {
      // Resolve package exports before importing the standalone data URL module.
      const example = (source ?? '').replace(
        /(\bfrom\s+)(['"])([^'"]+)\2/g,
        (_match, from: string, _quote, specifier: string) =>
          from + JSON.stringify(import.meta.resolve(specifier)),
      );
      const moduleUrl =
        'data:text/javascript;base64,' +
        Buffer.from(example).toString('base64') +
        '#' +
        encodeURIComponent(filename + ':' + String(index));
      await import(/* @vite-ignore */ moduleUrl);
    });
  }
}
