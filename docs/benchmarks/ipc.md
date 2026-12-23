| Command | Mean Wall Time [ms] | Change | Factor |
|:---|---:|---:|:---|
| `bun test/bench/workloads/request-roundtrip.ts 1000` | 81.5 ± 5.3 |  |  |
| `bun test/bench/workloads/concurrent-requests.ts 1000` | 53.1 ± 1.9 | -34.8% | (1.5x faster) |
| `bun test/bench/workloads/emit-throughput.ts 1000` | 36.7 ± 2.8 | -55.0% | (2.2x faster) |
| `bun test/bench/workloads/request-roundtrip.ts 5000` | 252.8 ± 5.3 | +210.2% | (3.1x slower) |
| `bun test/bench/workloads/concurrent-requests.ts 5000` | 138.9 ± 3.2 | +70.4% | (1.7x slower) |
| `bun test/bench/workloads/emit-throughput.ts 5000` | 64.9 ± 2.3 | -20.4% |  |
| `bun test/bench/workloads/request-roundtrip.ts 10000` | 465.0 ± 5.3 | +470.6% | (5.7x slower) |
| `bun test/bench/workloads/concurrent-requests.ts 10000` | 247.8 ± 6.9 | +204.0% | (3.0x slower) |
| `bun test/bench/workloads/emit-throughput.ts 10000` | 103.6 ± 3.8 | +27.1% |  |
