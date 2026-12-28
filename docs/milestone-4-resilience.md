# Milestone 4 — resilience and observability

Implemented with no dependencies added, no install script approvals, and no deployment.

## Policy and gateway settings

Create/update policies with `shadow: true|false`, `failureMode: CLOSED|OPEN|LOCAL`. Default is enforced CLOSED; updates can omit these fields to preserve current modes. Mode changes increment the existing policy version, never change tenant/policy identity, and migrate quota history between active namespaces. Other scopes continue enforcing when a shadow scope denies. Redis failure composition, fallback bounds and recovery are specified in [ADR 004](adr/004-degraded-enforcement.md).

| .env variable | Default | Purpose |
|---|---:|---|
| LIMITGATE_FALLBACK_ENTRIES | 1024 | maximum local policy records |
| LIMITGATE_FALLBACK_BURST | 10 | local maximum quota units per policy |
| LIMITGATE_GLOBAL_CONCURRENCY | 64 | total active quota/proxy requests |
| LIMITGATE_UPSTREAM_CONCURRENCY | 16 | concurrent requests per origin |
| LIMITGATE_CIRCUIT_FAILURES | 5 | consecutive upstream failure threshold |
| LIMITGATE_CIRCUIT_RESET_MS | 10000 | circuit-open cooldown |

`/health/ready` remains strict (PostgreSQL AND Redis responsive) even if configured degraded modes can serve selected authenticated routes. Redis reconnects automatically with capped exponential backoff, offline command queue and automatic resend disabled. No Redis quota command is retried except NOSCRIPT. `X-RateLimit-Source` indicates redis, local or open; remaining/accuracy headers are omitted when no enforced estimate exists. 503 denotes dependency/backpressure/circuit failure, 429 a quota denial, 504 an upstream deadline. Global concurrency guard wraps DB admission and proxy work, per-origin guard wraps upstream work. A rejected request after quota admission is charged (no unsafe quota refund).

Operator-only `GET /admin/metrics` returns actual process-local request counts/statuses, duration histogram and upper-bound p50/p95/p99, CPU/memory, quota/failure/shadow counters, Redis decision state, fallback occupancy, upstream breaker/concurrency state and latest 100 events. Empty percentiles are null, overflow upper bound is null. Requests have gateway-generated X-Request-Id; logs contain category/status/duration/ID only. No fake live dashboard data. Observability is not persistent or multi-instance aggregated yet.

## Reproduction

With the dedicated project PostgreSQL and Redis running in a normal local terminal:

```powershell
npm test
npm run test:m4
```

`test:m4` reuses the isolated `limitgate_m3_test` database, runs real PostgreSQL/HTTP, real Redis, and two-gateway integration suites; PostgreSQL test mode may use isolated port 55433. The Redis recovery test disconnects/reconnects only its own connection; it does not shut down a shared server. All Redis test keys belong to generated test tenants and are removed explicitly. No cloud load tests. `npm run test:m4 -- --postgres-only` runs PostgreSQL/HTTP tests without Redis; indicated Redis transports are mocks, not substitutes for actual Redis tests.

## Actual verification (2026-12-28)

- Regular unit/HTTP suite: 64/64 passed across 5 files, including real loopback upstream deadline (504). TypeScript typecheck across all workspaces and ESLint passed after the final fixes. OpenAPI YAML parsed (3.0.3, 12 paths).
- Real PostgreSQL 18.7 on isolated project-local cluster port 55433: 7 tests passed, including persisted shadow/failure modes, actual HTTP circuit open/recovery/shedding, operator metrics and outage behavior with injected Redis transport. Cluster stopped afterward. First run exposed a duplicate-response teardown error in the test fixture, fixed and rerun successfully.
- Real Redis suite: 16 scenarios blocked before execution (`Connection is closed`); two-gateway suite: 2 scenarios blocked by same connection hook. Prior WSL access denied in this session. No real Redis Lua/shadow migration/recovery or distributed correctness can be claimed yet.
- No benchmark claims, paid resources, new dependencies or lifecycle script approvals; Milestone 5 not started.

### Automatic reconnection verification gate (2026-12-28)

Added an integration test using the same ioredis transport options as production. A private ephemeral TCP relay forwards commands to the dedicated Redis server, cuts only its own client sockets, rejects connections during the outage, and restores forwarding. The test checks bounded local fallback, automatic reconnect without calling `connect()` again, retained Redis quota debt, no replay, and outage/recovery counters. It does not stop the Redis server or affect other services.

Current session: `npm run test:m4` failed before migration with PostgreSQL `ETIMEDOUT` on 127.0.0.1:55432. `npm run test:redis` failed setup with `Connection is closed` (17 tests skipped, including the new test); `wsl --list --verbose` returned `Wsl/E_ACCESSDENIED`. Typecheck, lint and 64 unit/HTTP tests passed. This is an unverified integration gate, not evidence of successful Redis recovery. Run `npm run test:m4` from the normal local terminal with existing dedicated services running. Milestone 5 is gated on successful verification.
