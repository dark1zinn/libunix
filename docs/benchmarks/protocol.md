| Command | Mean Wall Time [ms] | Change | Factor |
|:---|---:|---:|:---|
| `bun test/bench/workloads/protocol-frames.ts 10000` | 45.0 ± 2.1 |  |  |
| `bun test/bench/workloads/stream-accumulator.ts 10000` | 202.1 ± 2.5 | +349.4% | (4.5x slower) |
| `bun test/bench/workloads/protocol-frames.ts 50000` | 144.9 ± 4.9 | +222.1% | (3.2x slower) |
| `bun test/bench/workloads/stream-accumulator.ts 50000` | 904.3 ± 7.1 | +1910.6% | (20.1x slower) |
