# Benchmark follow-up: allocation pressure and phase timings (2026-12-28)

## Latest completed measured run

Raw report: .local/benchmarks/2026-12-28T05-44-27-576Z/report.json (all nine scenarios, prior optimized SQL).

| Metric | Initial run | Latest completed run | Target |
|---|---:|---:|---:|
| HTTP throughput | 497.22 RPS | 498.23 RPS | 500 RPS |
| Gateway p50 | 6.66 ms | 4.61 ms | - |
| Gateway p95 | 131.46 ms | 40.34 ms | - |
| Gateway p99 | 179.61 ms | 106.90 ms | - |
| Direct p95 | 0.90 ms | 0.60 ms | - |
| Difference of p95s | 130.56 ms | 39.74 ms | <10 ms |
| Unexpected errors | 1.10% (82) | 0% (0) | <0.1% |
| Dropped iterations | 39 | 25 | 0 |
| Exact token-bucket violations | 0 | 0 | 0 |
| Tenant isolation violations | 0 | 0 | 0 |

Latest 7476 successful gateway requests, 25 dropped scheduled iterations; k6 scheduling rounding accounts for the 7501 total scheduled attempts in this run. No gateway backpressure, quota rejections, Redis outages or upstream failures during the sustained gateway scenario. CPU (aggregate coordinator/upstream/gateway process) 12.859 s, peak RSS 218 MiB. p95 overhead target remains missed. Dynamic-policy-update scenario: 7500 requests, 499.95 RPS, p95 9.66 ms, p99 12.73 ms, zero unexpected errors or drops; not interchangeable with the cold gateway benchmark. Shared, weighted, tenant isolation scenarios had 0 quota violations and 0 unintended quota rejections. Real outage recovery field true.

## Investigation and optimization

The gateway k6 summary shows allocated VUs reached 55, exceeding the 30 preallocated VUs; max configured was 100. No gateway-side 503s were observed. With 500 arrivals/second and p99 ~107 ms, short latency spikes can occupy many VUs. Summary evidence demonstrates dynamic VU expansion coinciding with drops, not precisely which instant dropped or proof that VU allocation alone caused every drop. Request TTFB p95 40.34 ms vs negligible sending/connection time; the previous summary lacks stage-level DB/Redis/proxy data. The later update run was much faster, consistent with warm-path effects but not proof of cold DB or GC as the cause.

Fixed preallocation from 30 to the existing ceiling 100 for sustained scenarios; no max VU, arrival rate, duration, quota, concurrency, error/drop threshold change and no warmup excluded. This removes dynamic VU initialization during measured arrival scheduling. Increased initial generator memory is the tradeoff. For full paired direct+gateway reports added an actual post-run fail gate for gateway-added p95 >=10ms (difference of independent p95s, not paired latency). Actual targets unchanged.

Added fixed-memory phase histograms (gateway A/B): admission total, DB/pool/lock/config before quota, quota engine (includes Redis and fallback if applicable), and upstream proxy. Stage histograms record completed phase attempts only, and are reported as per-scenario counter deltas, including timing for a recovery probe in the outage scenario. Event-loop delay histogram is process-wide at 10ms sampling resolution, not per-request timing. No timing is exposed to anonymous clients, no identity labels or secrets. These diagnostics establish evidence for the next server bottleneck, before making speculative admission/cache/consistency modifications.

## Verification

- 66/66 unit/HTTP tests passed; workspace and tooling TypeScript checks, lint passed; 9/9 real PostgreSQL integration tests via isolated port 55433 passed. No change to distributed enforcement or proxy protection.
- Full fresh run attempted at .local/benchmarks/2026-12-28T05-48-39-178Z: failed before k6 scenarios because dedicated Redis connection was closed and normal readiness showed PostgreSQL and Redis down in sandbox. Incomplete report, not a measurement.
- Separate actual k6 direct-only diagnostic (500 RPS for 15s, 100 preallocated VUs): 7500 requests, 499.9676 RPS, zero dropped iterations, zero errors, p95 0.5691 ms. This run overlapped briefly with independent PostgreSQL tests, and does not measure gateway latency. Raw file .local/benchmarks/diagnostics/direct-2026-12-28T05-49-12-000Z.json.
- No paid services, package installs, cloud stress or deployment. Actual full end-to-end verification remains pending in normal terminal. Cost Rs 0.

## Reproduce

```powershell
npm run test:m4
npm run bench:local
```

A fresh timestamped report preserves prior data. Review stageHistograms, eventLoopDelayMs, workload and targetCheck alongside k6 raw summaries. If required, use npm run bench:direct as a separate load-generator-only check; never present it as gateway performance. Keep the 500 RPS target and original strict threshold values.
- Repeated direct-only diagnostic sequentially (no other test suite launched concurrently): 7501 requests, 500.0595 RPS, zero drops/errors, p95 0.5524 ms, p99 0.9527 ms, 100 VUs throughout. Raw .local/benchmarks/diagnostics/direct-2026-12-28T05-49-43-687Z.json. This confirms capacity of the direct local harness, not end-to-end gateway throughput.
