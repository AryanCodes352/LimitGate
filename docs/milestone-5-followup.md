# Milestone 5 follow-up — 2026-12-28

## Measured baseline (user's normal Windows terminal)

Read existing raw k6 JSON from .local/benchmarks/2026-12-28T05-34-53-671Z/report.json. All nine scenarios completed; gateway scenario exited 99 because thresholds failed. These were measured before the query optimizations described below. Two independent gateway connections ran in one Node process, local PostgreSQL + Redis.

| Scenario | HTTP RPS | p50 ms | p95 ms | p99 ms | Accepted | Denied (quota) | Unexpected error rate | Dropped iterations |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Direct upstream | 500.05 | 0.44 | 0.90 | 1.09 | 7501 | 0 | 0% | 0 |
| Gateway at target 500 RPS | 497.22 | 6.66 | 131.46 | 179.61 | 7380 | 0 | 1.10% | 39 |
| Shared quota | 297.29 | 36.95 | 181.04 | 231.15 | 20 | 80 | 0% | n/a |
| Weighted exact quota | 778.15 | 22.68 | 31.13 | 32.55 | 6 | 94 | 0% | n/a |
| Tenant isolation | 747.08 | 25.20 | 30.28 | 33.63 | 40 | 60 | 0% | n/a |
| Policy update under traffic | 499.38 | 6.54 | 14.85 | 35.03 | 7500 | 0 | 0% | 0 |
| Slow upstream | 32.80 | 6.12 | 3042.39 | 3042.90 | 0 | 0 | 0%* | n/a |
| Circuit breaker | 310.33 | 41.62 | 173.79 | 318.73 | 0 | 0 | 0%* | n/a |
| Redis disconnect | 332.28 | 43.12 | 168.39 | 242.84 | 0 | 0 | 0%* | n/a |

*Expected overload/failure responses are not unexpected errors. Burst RPS is not a sustained-throughput result. The gateway baseline had 82 backpressure rejections (503s), no Redis outage and 39 dropped arrival iterations. Difference of p95s: 130.56 ms, not per-request latency overhead. Target 500 RPS, <10 ms p95 overhead and <0.1% unexpected errors not achieved. Gateway/coordinator process peak RSS 226.5 MiB and combined user/system CPU 15.109 s over the timed scenario. Shared, weighted and isolation quotas each reported zero violations and zero unintended quota rejections. Outage rejected all 100 requests, then an actual Redis-backed request succeeded following client reconnection. Policy update completed without unexpected errors. Slow upstream: 84 backpressure rejections and 16 upstream failures; circuit: 99 circuit rejections and one upstream failure. Do not claim real Redis server shutdown (client disconnected).

## Fixes and new verification

- User browser report: 4/5 passed. Policy editor was visible and had a combobox named Policy, but exact label locator timed out. Replaced implicit nested labels with explicit unique htmlFor/id associations throughout the form; retained strict locator by accessible combobox role and name. Rerun in a normal terminal, no assertion removed.
- npm audit: installed verified patched versions effect 3.22.6 and mysql2 3.27.0 via exact npm overrides and offline cached update. No lifecycle scripts approved or executed by the install. Prisma 7.10.1 retained. Fresh audit registry unreachable from this session.
- Admission optimization: combined candidate lookup with tenant FOR SHARE lock; parameterized joined SQL reads avoid extra endpoint/upstream and policy/version relation queries. Fresh authorization read after lock and tenant-scoped policy selection maintained; lock spans Redis decision, administrative updates still acquire FOR UPDATE. Added regression test for concurrent revocation and post-lock admission. Real isolated PostgreSQL suite 9/9 passed (mock Redis transport in these DB tests), 65 unit/HTTP tests passed, lint, workspace/tooling typecheck, generation and production build passed.
- k6 now confirmed installed; local Redis/PostgreSQL readiness still returns down within the sandbox. After-change benchmark not measured. Retest at unchanged targets and compare with this baseline. No change to concurrency limits, admission thresholds, quota correctness or benchmark target.
- No release or deployment. Cost Rs 0.

## Re-run from normal terminal

```powershell
npm run test:browser
npm audit
npm run test:m4
npm run bench:local
```

Keep original raw report; new run writes a distinct timestamped directory. Do not publish until verification is complete. If the 500-RPS target still fails, use a bounded rate sweep (e.g. 200 / 300 / 400 / 500 RPS), report the highest measured rate meeting all limits, and keep the original target visible.
