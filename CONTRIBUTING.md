# Contributing

Use a current patch release of Node.js 22 or 24 and npm. Clone the repository and run `npm ci` to install the locked development dependencies and build the package. See [SPEC.md](SPEC.md) for scope and design, and [AGENTS.md](AGENTS.md) for repository rules.

## Verification

- Run `npm run lint` and `npm run typecheck`.
- Run `npm test` to build and run the full suite with coverage. Every global coverage metric must reach 95%.
- Run `npm run publint` and `npm run attw` after building to verify the package and its TypeScript declarations.
- After building, run `deno run scripts/runtime-smoke.mjs` or `bun scripts/runtime-smoke.mjs` with the corresponding runtime installed. CI runs both on Linux and runs the browser-like smoke tests on every Node.js matrix entry. The browser-like tests exercise the built modules in an isolated JavaScript realm with a Web TextEncoder. Browser engine integration is outside that smoke test.
- To measure throughput, set `JSONMEND_BENCHMARK=1` in your shell and run `npm run benchmark`. See the [benchmark methodology and results](docs/benchmarks.md).

CI checks Ubuntu, Windows, and macOS on Node.js 22 and 24. Use LF line endings. Keep shell invocations portable and give subprocesses a timeout and bounded captured output.

## Changes and tests

Write tests first. Use an independent oracle such as an official standard, another established implementation, or reasoning recorded in a test comment. Cite upstream specifications and fixture revisions. Use synthetic inputs only and construct secret-like values at runtime. Add an adversarial test for a security claim or document the corresponding limitation.

Write documentation examples as complete fenced `js` modules with assertions. The suite discovers and executes them from both READMEs and the guides. See the [API reference](docs/api.md) for an example.

Update [SPEC.md](SPEC.md) when a deliberate design decision changes and explain the reason. Record user-facing changes in [CHANGELOG.md](CHANGELOG.md). Submit source changes for review without publishing a package, tagging a release, or deploying an artifact.
