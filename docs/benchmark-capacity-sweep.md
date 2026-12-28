# Benchmark capacity sweep and admission snapshot optimization (2026-12-28)

## Latest completed report, before this change

Raw: .local/benchmarks/2026-12-28T06-03-57-423Z/report.json (preserved). 500 offered RPS for 15 seconds, 100 preallocated/max VUs.

| Measured metric | Direct | Gateway | During policy update |
|---|---:|---:|---:|
| HTTP RPS including failures | 500.03 | 499.97 | 499.38 |
| Success count | 7501 | 7457 | 6901 |
| p95 HTTP latency (ms) | 0.838 | 28.979 | 210.241 |
| p99 HTTP latency (ms) | 1.025 | 153.119 | 330.720 |
| Unexpected error rate | 0% | 0.5733% | 7.9007% |
| Dropped arrivals | 0 | 0 | 8 |
| Backpressure rejections | 0 | 43 | 592 |

Gateway and update returned exit 99. The gateway-added p95 difference was 28.141 ms, failing the <10ms target. During update the difference to direct was 209.402 ms. Error rates exceed <0.1%; 500 offered RPS does not equal sustainable 500 successful RPS. Exact-algorithm test scenarios (shared, weighted, isolation) returned zero violations and zero unintended quota rejections; do not infer 500-RPS sustained quota throughput from their short bursts.

Observed stage histogram quantiles are **upper bounds**, not exact elapsed values and not additive:

| Stage | Gateway p95 upper (ms) | Gateway p99 upper (ms) | Update p95 upper (ms) | Update p99 upper (ms) |
|---|---:|---:|---:|---:|
| Admission total | 30 | 250 | 250 | 500 |
| DB before quota (pool, lock, reads, and validation) | 20 | 250 | 250 | 500 |
| Quota engine | 2 | 5 | 5 | 8 |
| Upstream proxy | 5 | 8 | 15 | 20 |

All unexpected HTTP errors in these two cases are accounted for by existing backpressure counters (43/7500, 592/7493); no Redis outages or upstream failures. Report cannot distinguish global vs per-origin backpressure, nor specific DB pool/lock/SQL sub-phases. DB before quota is the dominant measured tail; Redis is not proven to be the bottleneck. Writer lock contention during dynamic update is plausible, not proven by prior coarse timings. k6 generator preallocation eliminated the regular gateway dropped iterations (previously 25) but did not resolve server-side errors.

## Targeted fix and verification

- Retained separate tenant FOR SHARE lock query and fresh post-lock snapshot. Combined auth, endpoint/upstream and active-policy/version reads into one parameterized SQL statement, from four pre-quota database statements to two (excluding transaction begin/commit). Uses tenant-scoped joins, post-lock credential revalidation, left joins for correct unauthorized/route-not-found/missing-policy outcomes, no stale TTL caches, no changes to Lua or atomic policy semantics. Locks retained through quota decision.
- Added distinct pool/acquire, tenant lock query and post-lock snapshot timings. These include scheduling and execution overhead, not server-side SQL EXPLAIN timings. Split global and upstream backpressure counters while retaining aggregate. No limits relaxed.
- Added real PostgreSQL regression coverage for two tenants sharing an endpoint path with different weights/capacities, active policy version updates, and revoked credentials. Existing lock/revocation tests retained. Real PostgreSQL integration transport mocks Redis explicitly; not a substitute for full Redis correctness.

## Bounded sweep

npm run bench:sweep runs once at 100, 250, 500 RPS. At each rate, direct baseline, gateway and gateway-during-update each run 15s with 100 preallocated/max VUs, unchanged thresholds. No warmup discarded. Threshold failures do not stop subsequent rates, but incomplete infrastructure startup stops remaining attempts. New directories and a sweep summary preserve failed results. Separate maximum tested rate passing normal and both normal/update criteria; require p95 difference <10ms, unexpected errors <0.1%, zero drops, at least scheduled request count, successful update where applicable, and k6 exit success. Report completed HTTP and successful RPS separately. Never extrapolate beyond tested rates. Full correctness suite separately remains required.

Attempt raw summary: .local/benchmarks/sweeps/2026-12-28T06-09-11-889Z/summary.json. The 100-RPS run exited before executing any k6 traffic (Redis connection closed); .local/benchmarks/2026-12-28T06-09-11-889Z-100/report.json is incomplete. 250 and 500 intentionally not attempted because the same dependency startup failed. No retry, no invented values, both maximum sustainable throughput fields null. User must run the same sweep in normal terminal with dedicated services accessible. No resource/security permission bypass.

Host observed by Node: Intel Core i5-13450HX, 16 logical CPUs, 16,849,256,448 bytes (~15.69 GiB) total memory. Latest gateway coordinator-process peak RSS ~212.9 MiB, combined CPU ~13.202 s over the ~15s test; update ~222.9 MiB and ~12.860 s CPU, event-loop max 64.16 ms during update. These include gateway/coordinator/upstream in one Node process, not separate PostgreSQL/Redis/k6 processes, so cannot establish whole-machine saturation or hardware maximum. Shared Windows/WSL scheduling, background load, DB pool/lock waits and available memory can affect measurements; do not blame hardware conclusively without evidence.

Cost Rs 0, no installs, no cloud testing, no deployment. Milestone 6 remains blocked on verification.
