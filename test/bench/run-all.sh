#!/usr/bin/env bash
set -euo pipefail
BENCH_DIR="$(cd "$(dirname "$0")" && pwd)"
source "$BENCH_DIR/_common.sh"

# Fixed-iteration overview: protocol (adapter-agnostic) + IPC/E2E bun vs node.
# `env` because hyperfine 2 runs commands without a shell.
hyperfine \
    --warmup 1 \
    --export-markdown "$DOCS_DIR/summary.md" \
    --export-json "$RESULTS_DIR/summary.json" \
    "bun $WORKLOADS/protocol-frames.ts 50000" \
    "bun $WORKLOADS/stream-accumulator.ts 10000" \
    "env BENCH_ADAPTER=bun bun $WORKLOADS/request-roundtrip.ts 1000" \
    "env BENCH_ADAPTER=node bun $WORKLOADS/request-roundtrip.ts 1000" \
    "env BENCH_ADAPTER=bun bun $WORKLOADS/concurrent-requests.ts 1000" \
    "env BENCH_ADAPTER=node bun $WORKLOADS/concurrent-requests.ts 1000" \
    "env BENCH_ADAPTER=bun bun $WORKLOADS/emit-throughput.ts 5000" \
    "env BENCH_ADAPTER=node bun $WORKLOADS/emit-throughput.ts 5000" \
    "env BENCH_ADAPTER=bun bun $WORKLOADS/full-stack-e2e.ts 500" \
    "env BENCH_ADAPTER=node bun $WORKLOADS/full-stack-e2e.ts 500"

bash "$BENCH_DIR/run-protocol.sh"
bash "$BENCH_DIR/run-ipc.sh"
bash "$BENCH_DIR/run-ipc-node.sh"
bash "$BENCH_DIR/run-e2e.sh"
bash "$BENCH_DIR/run-e2e-node.sh"
