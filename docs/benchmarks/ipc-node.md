| Command | Mean Wall Time [ms] | Change | Factor |
|:---|---:|---:|:---|
| `bun test/bench/workloads/request-roundtrip.ts 1000` | 96.6 ± 2.8 |  |  |
| `bun test/bench/workloads/concurrent-requests.ts 1000` | 67.2 ± 2.5 | -30.4% | (1.4x faster) |
| `bun test/bench/workloads/emit-throughput.ts 1000` | 39.4 ± 2.2 | -59.2% | (2.5x faster) |
| `bun test/bench/workloads/request-roundtrip.ts 5000` | 282.4 ± 5.9 | +192.2% | (2.9x slower) |
| `bun test/bench/workloads/concurrent-requests.ts 5000` | 158.0 ± 5.0 | +63.5% | (1.6x slower) |
| `bun test/bench/workloads/emit-throughput.ts 5000` | 63.2 ± 1.9 | -34.6% | (1.5x faster) |
| `bun test/bench/workloads/request-roundtrip.ts 10000` | 503.7 ± 8.1 | +421.2% | (5.2x slower) |
| `bun test/bench/workloads/concurrent-requests.ts 10000` | 268.5 ± 6.1 | +177.8% | (2.8x slower) |
| `bun test/bench/workloads/emit-throughput.ts 10000` | 93.9 ± 2.9 | -2.9% |  |
