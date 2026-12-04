# Benchmarks

Install the development dependencies, set `JSONMEND_BENCHMARK=1` in your shell, and run `npm run benchmark`. The script measures throughput and checks each implementation's final value against the generated fixture. The default test suite has no wall-clock performance assertions.

The fixture contains 200 synthetic objects with boolean, string, and numeric fields. The strict document is 14,660 bytes. Its 13,260-byte repair variant uses unquoted keys, single quotes, Python booleans, and trailing commas. The streaming cases feed 256-byte chunks. The snapshot case reads each chunk's latest snapshot value. The [partial-json 0.1.7](https://github.com/promplate/partial-json-parser-js) case parses the accumulated prefix at the same intervals. The two libraries can show different intermediate values for unfinished tokens. Native `JSON.parse` and [jsonrepair 3.15.0](https://github.com/josdejong/jsonrepair) receive a full document.

Throughput is input megabytes divided by elapsed seconds, based on the median of five samples of 25 iterations after warmup. These measurements are from Node.js 24.23.0 on Windows x64 with an AMD Ryzen 9 7900X3D.

| Case                                                            |   MB/s |
| --------------------------------------------------------------- | -----: |
| `JSON.parse`, complete strict document                          | 465.22 |
| jsonmend, strict stream                                         |  22.86 |
| jsonmend, repair stream                                         |  10.71 |
| `jsonrepair` followed by `JSON.parse`, complete repair document |  20.48 |
| jsonmend, strict stream with snapshot values read               |   4.05 |
| `partial-json`, strict prefixes                                 |   1.95 |

The core ESM entry point measured **7,694 bytes gzipped**. The CI build sums the gzip sizes of the entry point and each unique imported chunk and fails above **8,192 bytes**. The schema and tool-call adapters are optional entry points.
