| Command | Mean Wall Time [ms] | Change | Factor |
|:---|---:|---:|:---|
| `bun test/bench/workloads/protocol-frames.ts 50000` | 144.6 ± 6.7 |  |  |
| `bun test/bench/workloads/stream-accumulator.ts 10000` | 203.3 ± 5.9 | +40.6% | (1.4x slower) |
| `env BENCH_ADAPTER=bun bun test/bench/workloads/request-roundtrip.ts 1000` | 80.9 ± 2.2 | -44.0% | (1.8x faster) |
| `env BENCH_ADAPTER=node bun test/bench/workloads/request-roundtrip.ts 1000` | 99.1 ± 4.3 | -31.5% | (1.5x faster) |
| `env BENCH_ADAPTER=bun bun test/bench/workloads/concurrent-requests.ts 1000` | 53.9 ± 1.5 | -62.7% | (2.7x faster) |
| `env BENCH_ADAPTER=node bun test/bench/workloads/concurrent-requests.ts 1000` | 70.3 ± 2.0 | -51.4% | (2.1x faster) |
| `env BENCH_ADAPTER=bun bun test/bench/workloads/emit-throughput.ts 5000` | 66.7 ± 1.9 | -53.8% | (2.2x faster) |
| `env BENCH_ADAPTER=node bun test/bench/workloads/emit-throughput.ts 5000` | 65.7 ± 2.0 | -54.6% | (2.2x faster) |
| `env BENCH_ADAPTER=bun bun test/bench/workloads/full-stack-e2e.ts 500` | 76.1 ± 2.1 | -47.3% | (1.9x faster) |
| `env BENCH_ADAPTER=node bun test/bench/workloads/full-stack-e2e.ts 500` | 91.9 ± 4.0 | -36.5% | (1.6x faster) |
