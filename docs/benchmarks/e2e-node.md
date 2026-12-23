| Command | Mean Wall Time [ms] | Change | Factor |
|:---|---:|---:|:---|
| `bun test/bench/workloads/full-stack-e2e.ts 100` | 49.2 ± 3.0 |  |  |
| `bun test/bench/workloads/full-stack-e2e.ts 500` | 87.2 ± 2.7 | +77.4% | (1.8x slower) |
| `bun test/bench/workloads/full-stack-e2e.ts 1000` | 125.6 ± 3.4 | +155.6% | (2.6x slower) |
