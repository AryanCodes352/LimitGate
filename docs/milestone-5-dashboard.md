# Milestone 5: Operator console, security and local benchmarks

## Operator console

Run the dedicated Redis and PostgreSQL services, then open separate normal terminal sessions:
```powershell
npm run dev
npm run dev:upstream
npm run dev:dashboard
```
Open http://127.0.0.1:5173. Enter the operator token from the ignored local .env (a random token was generated only if absent). No token is embedded in the client bundle or persisted in browser storage. Disconnect clears the session. The Vite dev server proxies only /health, /admin and /api to the local gateway; the gateway itself still authenticates and enforces allowlisted origins. Never expose this development setup publicly.

Overview reads /health/ready and /admin/metrics; throughput is calculated from consecutive process counters and a browser sampling clock. Histograms and latency percentiles are upper bounds, not precise quantiles. Metrics include health/admin requests and reset on process restart. Tenant inventory and immutable audit history are bounded to 100 items; no pagination or per-tenant analytics aggregation yet. Policy editor enforces optimistic updates via the existing API; algorithms and window lengths cannot change in-place. Key issue/rotation reveal raw secrets once. Simulator has a separately labeled hypothetical unit-cost model and a real read-only request mode. Benchmark report viewer imports a local file without uploading it.

## Verification commands

```powershell
npm run lint
npm run typecheck
npm run typecheck:tools
npm test
npm run build
npm run test:m4
npm run test:browser
npm audit --json
```

Browser tests intercept APIs with explicit synthetic fixtures, solely for UI assertions; real live telemetry is not seeded. Real HTTP and PostgreSQL tests verify the backend separately. Browser tests use installed Chrome or Edge and keep Chromium sandbox enabled. No real dashboard screenshot is claimed until browser execution passes.

## Local k6 benchmarks

Install the free open-source k6 binary locally if missing (no account, paid plan or cloud service needed). Run the dedicated PostgreSQL and Redis instances, migrate the isolated test database using npm run test:m4 -- --postgres-only, then:
```powershell
npm run bench:local
npm run bench:local -- gateway
```
A single scenario may be selected: direct, gateway, shared, weighted, isolation, update, slow, circuit, outage.
The harness refuses non-loopback Redis/DB URLs and uses only the existing limitgate_m3_test DB; it boots two independent gateway DB/Redis clients and HTTP servers plus a mock upstream on ephemeral loopback ports. The two gateways are in one Node process, not separate OS processes. Test tenants are uniquely generated, keys expire and are revoked, Redis test keys are removed; immutable DB history remains in the test database. No unrelated services are stopped. The direct and gateway runs default to 500 arrival-rate RPS, 15 seconds, max 100 VUs; environment overrides LG_RATE (1–500) and LG_SECONDS (1–60) are bounded. Bursts use 20 VUs and 100 iterations. Exact quotas use very slow refill and post-run per-tenant acceptance bounds; update runs a version change during traffic. Slow/failed upstreams and deliberate Redis client disconnection exercise protection, not a Redis server shutdown. Existing real integration suite separately covers network interruption and automatic reconnect. The aggregate process CPU and RSS include both gateway instances, mock upstream and benchmark coordinator, not k6 itself.

Raw k6 summary JSON and report.json go into ignored .local/benchmarks/<timestamp>/. Import report.json into the dashboard. Review HTTP requests rate, median/p95/p99, unexpected error rate, dropped iterations, accepted/denied counts, exact per-tenant quota violations and unintended rejections, CPU and RSS. Gateway-added p95 is the difference of direct and gateway p95, not a paired latency distribution. Targets are 500 sustained RPS, p95 overhead below 10 ms, unexpected errors below 0.1%, zero exact violations. Results are never fabricated.

## Actual results (2026-12-28)

- 65 unit/HTTP tests passed in six files; lint, strict workspace and tooling typecheck, production build passed.
- PostgreSQL 18.7 isolated port 55433: 8 real integration tests passed, no pending migrations. Existing cluster stopped afterward. Dedicated normal port 55432 timed out in this sandbox.
- OpenAPI YAML parsed, 14 paths. Secret file and benchmark artifacts ignored by Git.
- Playwright discovered five browser tests. Edge failed before assertions (Crashpad named-pipe failure). Sandbox-enabled Chrome retry also failed at launch. Browser assertions and screenshot verification are pending; no pass count claimed.
- npm audit advisory retrieval failed: registry DNS ENOTFOUND. Code review and HTTP security tests passed, dependency advisory status unknown.
- k6 missing from PATH: benchmark command exited without starting services or measuring performance. No throughput, latency, overhead, errors, dropped iterations, CPU or memory benchmark values available.
- User reported Milestone 4 passed in normal terminal; sandbox still cannot independently connect to real Redis.
- No paid services, new npm dependencies, deployment, publication, or changes to other projects. Milestone 6 not started.

**Verification update:** the normal user terminal ran k6 successfully across all nine scenarios and Playwright passed four of five tests. See [measured results and remediation](milestone-5-followup.md) for the current status; the earlier blocked-run bullets are historical.
