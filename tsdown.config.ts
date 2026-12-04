export default [
  {
    entry: {
      index: 'src/index.ts',
      schema: 'src/schema.ts',
      llm: 'src/llm.ts',
    },
    platform: 'neutral',
    target: 'es2022',
    format: ['esm', 'cjs'],
    dts: true,
    minify: {
      compress: { keepNames: { function: true, class: true } },
      mangle: { keepNames: true },
    },
  },
  {
    entry: ['src/cli.ts'],
    platform: 'node',
    target: 'node22',
    format: 'esm',
    dts: false,
  },
];
