# Benchmark results — 28 December 2026

## Latest completed local capacity sweep

Raw evidence: [summary](raw/sweeps/2026-12-28T06-11-57-591Z/summary.json), [100 RPS](raw/2026-12-28T06-11-57-591Z-100/report.json), [250 RPS](raw/2026-12-28T06-11-57-591Z-250/report.json), [500 RPS](raw/2026-12-28T06-11-57-591Z-500/report.json). Each rate: direct upstream, gateway, gateway under policy updates; 15 seconds each, 100 preallocated/max VUs; no warm-up excluded. Successful RPS excludes failed requests. Added p95 is the difference of independently observed HTTP p95s, not a per-request timing or isolated gateway CPU cost.

| Offered RPS | Scenario | Successful RPS | HTTP p95 ms | Added p95 ms | Unexpected errors | Dropped | Full target |
|---:|---|---:|---:|---:|---:|---:|---|
| 100 | Normal | 100.00 | 11.73 | 10.57 | 0% | 0 | Fail |
| 100 | Update | 100.00 | 12.07 | 10.90 | 0% | 0 | Fail |
| 250 | Normal | 249.93 | 14.69 | 13.30 | 0% | 0 | Fail |
| 250 | Update | 249.88 | 10.53 | 9.14 | 0% | 0 | Pass (update only) |
| 500 | Normal | 499.56 | 13.76 | 13.11 | 0.08% | 0 | Fail |
| 500 | Update | 499.87 | 24.60 | 23.95 | 0% | 0 | Fail |

**Highest observed short-run successful throughput:** 499.56 RPS at 500 offered normal traffic. **Maximum sustainable throughput meeting all original targets: not established** (both summary fields null). The original added p95 <10 ms, unexpected errors <0.1%, zero drops and scheduled request completion criteria were not relaxed. At 500 normal: 7,495/7,501 successes, six global backpressure rejections, p50 4.51 ms and p99 109.21 ms. Update: 7,501 successes, p99 47.00 ms.

## Earlier results and why the optimization stopped

[Pre-optimization full suite](raw/2026-12-28T06-03-57-423Z/report.json): at 500 offered RPS normal p95 28.98 ms, 43 unexpected errors (0.57%), zero drops; update p95 210.24 ms, 592 errors (7.90%), eight drops. DB admission-stage histogram bounds dominated the tail; SQL read consolidation retained fresh post-lock snapshots and quota correctness. Latest results show materially lower latency and fewer errors, not proof of causation or a production SLA. Exact shared-quota, weighted and isolation scenarios in the earlier full suite observed zero quota violations and unintended quota rejections (20, 6 and 40 allowed respectively). Redis fail-closed outage scenario rejected 100 requests and subsequent reconnection succeeded. These short scenario results are not an endurance or cluster-wide SLA. See [phase analysis](../benchmark-capacity-sweep.md).

## Moderate-load endurance

Command: `npm run bench:endurance` (requires local k6, dedicated PostgreSQL and Redis). Direct baseline and gateway each run once at 100 offered RPS for 60 seconds, with unchanged k6 thresholds and added-p95 target. The [initial attempt](raw/2026-12-28T06-16-10-785Z/report.json) stopped before any traffic because Redis was inaccessible in the restricted execution session. The owner subsequently completed two actual runs in the normal terminal; both are preserved.

| Metric | Earlier run direct | Earlier run gateway | Latest run direct | Latest run gateway |
|---|---:|---:|---:|---:|
| Accepted requests | 6,000 | 6,000 | 6,000 | 6,001 |
| Successful RPS | 100.00 | 100.00 | 100.00 | 100.00 |
| p50 (ms) | 0.52 | 6.14 | 0.53 | 7.07 |
| p95 (ms) | 1.10 | 10.84 | 1.20 | 14.90 |
| p99 (ms) | 1.26 | 14.35 | 1.52 | 22.48 |
| Max (ms) | 6.68 | 144.04 | 7.96 | 127.68 |
| Unexpected errors | 0% | 0% | 0% | 0% |
| Dropped iterations | 0 | 0 | 0 | 0 |
| Unintended rejections | 0 | 0 | 0 | 0 |
| Node peak RSS (MiB) | 143.48 | 207.36 | 126.52 | 165.50 |
| Node CPU seconds | 2.52 | 16.80 | 3.34 | 22.47 |

- Earlier [12:04 IST start](raw/2026-12-28T06-34-44-598Z/report.json): added p95 9.73 ms, full target passed.
- Latest [15:36 IST start](raw/2026-12-28T10-06-31-422Z/report.json): added p95 13.70 ms, full target failed although both k6 scenarios exited 0. No Redis outages, quota denials or backpressure rejections; 6,001 Redis quota decisions.
- This demonstrates successful 60-second moderate-load operation in these runs, not repeatable compliance with the latency target or multi-hour endurance. Maximum sustainable throughput meeting all original criteria remains unestablished; the latest run missed the target. Exact quota violation fields are null for endurance (not an exact-quota stress scenario).
- Both runs share the host with the load generator, Redis and PostgreSQL. RSS/CPU figures cover the Node coordinator, not the whole machine. Run-to-run variation is observed; its cause was not measured. No further optimization or cloud load tests.

## Reproduction and limitations

- `npm run bench:local`: complete local correctness/failure/performance matrix.
- `npm run bench:sweep`: fixed 100/250/500-RPS sweep.
- Raw reports and k6 summaries (including failed and incomplete attempts) are retained under [raw/](raw/); future runs write unique directories under ignored .local/benchmarks.
- Hardware recorded by the runner: Windows x64, Intel Core i5-13450HX, 16 logical CPUs, 15.69 GiB RAM. At 500 normal the measured Node coordinator peak RSS was about 200.8 MiB and CPU time 11.41 s; update 213.4 MiB and 10.02 s. This includes co-located gateway/upstream/coordinator, not the whole system or separate Redis, PostgreSQL and k6 consumption. WSL/host scheduling and background contention may affect the tail; hardware saturation was not established.
- No cloud performance, long-term availability, multi-region, Redis Cluster or production-capacity claim. The public demo has deliberately much lower admission limits.

