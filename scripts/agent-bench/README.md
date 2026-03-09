# Agent Coding Benchmarks

This suite measures convergeIDE agent coding quality for core workflows:

- Create file
- Refactor function
- Multi-file edit
- Lint-fix loop

## Commands

From repo root:

```shell
node scripts/agent-bench/run-bench.mjs init all
```

This creates per-task workspaces under `scripts/agent-bench/runs/<task-id>/workspace` and prompt files at `scripts/agent-bench/runs/<task-id>/PROMPT.md`.

After running the agent on each task workspace:

```shell
node scripts/agent-bench/run-bench.mjs score all
```

Results are printed and saved to `scripts/agent-bench/runs/results.md`.
Structured output is also saved to:

- `scripts/agent-bench/runs/results.json` (latest)
- `scripts/agent-bench/runs/history/<timestamp>.json` (historical snapshots)

## Golden Replay + Regression Tracking

After a strong run, set/update a baseline:

```shell
node scripts/agent-bench/run-bench.mjs set-baseline main
```

After future runs, compare latest results against that baseline:

```shell
node scripts/agent-bench/run-bench.mjs compare main
```

Comparison report is saved to `scripts/agent-bench/runs/compare-main.md`.

Generate a trend chart from run history:

```shell
node scripts/agent-bench/run-bench.mjs trend
```

Trend report is saved to `scripts/agent-bench/runs/trend.md`.

## CI Pass/Fail Gate

Run CI gate against baseline:

```shell
node scripts/agent-bench/run-bench.mjs gate main
```

Environment variables:

- `AGENT_BENCH_MIN_SCORE` (default `80`)
- `AGENT_BENCH_MAX_OVERALL_REGRESSION` (default `0`)
- `AGENT_BENCH_MAX_CAPABILITY_REGRESSION` (default `3`)

CI workflow: `.github/workflows/agent-bench-gate.yml`

For CI to pass, repo should include:

- latest `scripts/agent-bench/runs/results.json`
- baseline `scripts/agent-bench/baselines/main.json`

One-command bootstrap for those files:

```shell
node scripts/agent-bench/run-bench.mjs bootstrap-ci main
```

Full CI-style local run (score -> bootstrap baseline -> compare -> gate):

```shell
npm run agent-bench:full-ci
```

## Typical Loop

1. `init all`
2. Open a task workspace in convergeIDE
3. Paste the task prompt from `PROMPT.md`
4. Let agent complete the task
5. Repeat for all tasks
6. `score all`

## Extending Benchmarks

Add a new JSON file in `scripts/agent-bench/tasks/`:

- `id`: unique task id
- `capabilities`: list of capability labels (for subscore reporting)
- `prompt`: exact instruction for the agent
- `initialFiles`: map of file path -> initial contents
- `checks`: validators:
  - `file_exists`
  - `file_contains`
  - `file_not_contains`
  - `json_field_equals`

