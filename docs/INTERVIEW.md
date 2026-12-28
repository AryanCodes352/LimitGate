# Interview notes and honest resume bullets

**30-second explanation:** LimitGate implements multi-tenant hierarchical quota enforcement with atomic Redis Lua, database-backed policy versions and a fail-closed allowlisted gateway. The exact token bucket and sliding log differ from the approximate two-window weighted counter. The dashboard shows observed metrics, not synthetic live data.

**Possible resume bullets, based on recorded local evidence:**
- Built a TypeScript/Redis/PostgreSQL API gateway with atomic tenant/client/endpoint quotas, weighted requests, versioned policies and bounded failure handling.
- Benchmarked 499.56 successful requests/sec over 15 seconds at 500 offered RPS locally, with zero generator drops, 0.08% unexpected errors and 13.11 ms added p95; the <10 ms latency target was not met.
- Consolidated DB admission snapshot reads, observing gateway p95 fall from 28.98 to 13.76 ms and policy-update p95 from 210.24 to 24.60 ms in separate local tests; preserved failed reports and did not relax thresholds.

- Completed two local 60-second 100-RPS runs, handling 6,000 and 6,001 gateway requests respectively with zero unexpected errors or drops; added p95 varied from 9.73 to 13.70 ms, so repeatable latency-target compliance was not established.

**Interview questions:**
- Why Lua? A single Redis operation evaluates all scopes before deductions, avoiding partial commits and interleaving.
- Why stable keys? Policy version changes must never grant a fresh quota automatically; conservative transitions preserve debt/history or reject unsafe changes.
- Why approximate sliding counter? Lower memory cost in exchange for estimation error near window boundaries; do not guarantee exact quotas.
- Why not cache credentials? Revocation and policy changes need immediate correctness, so the tenant lock and post-lock DB snapshot preserve the intended consistency boundary.
- What did the benchmark reveal? DB admission dominated histogram bounds; consolidation reduced round trips; remaining tails and hardware saturation are not fully characterized.
- What happens on Redis loss? Explicit closed/open/local bounded policy; local fallback does not coordinate across instances.
- Why no cloud load test? Free public demo is deliberately bounded; local benchmark results cannot be represented as hosted SLA.

