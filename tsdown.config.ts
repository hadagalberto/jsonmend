export default [
  {
    entry: { index: 'src/index.ts', schema: 'src/schema.ts' },
    platform: 'neutral',
    target: 'es2022',
    format: ['esm', 'cjs'],
    dts: true,
    minify: { mangle: false },
  },
  {
    entry: ['src/cli.ts'],
    platform: 'node',
    target: 'node22',
    format: 'esm',
    dts: false,
  },
];
