| Command | Mean Wall Time [ms] | Change | Factor |
|:---|---:|---:|:---|
| `bun test/bench/workloads/full-stack-e2e.ts 100` | 38.1 ± 2.3 |  |  |
| `bun test/bench/workloads/full-stack-e2e.ts 500` | 73.2 ± 2.7 | +92.3% | (1.9x slower) |
| `bun test/bench/workloads/full-stack-e2e.ts 1000` | 102.5 ± 2.9 | +169.1% | (2.7x slower) |
