# Milestone 3 — implemented; real Redis verification pending

## Local control plane

Set a cryptographically random operator token of at least 32 characters in `.env` (not committed). The default empty token disables administrative access. `LIMITGATE_UPSTREAM_ORIGINS` is a comma-separated list of exact `http://127.0.0.1:PORT` origins; default is mock upstream port 4101. No arbitrary external upstreams, dynamic DNS, query forwarding or redirect following. The proxy only forwards configured tenant routes under `/api`, with JSON bodies <=64 KiB, JSON responses <=1 MiB, a basic three-second timeout, and no inbound Authorization/API key/cookie forwarding or upstream cookie/header forwarding. All admin responses are no-store; secrets are returned once on key issue/rotate, never in lists/audits.

Operator API uses `Authorization: Bearer <operator-secret>`:

| Method | Path | Body / action |
|---|---|---|
| POST | /admin/tenants | `{name}` |
| POST | /admin/tenants/:tenantId/clients | `{name}` |
| POST | /admin/tenants/:tenantId/endpoints | `{method,path,baseUrl,cost}` |
| POST | /admin/tenants/:tenantId/clients/:clientId/keys | optional `{expiresInSeconds}` |
| GET | /admin/tenants/:tenantId/clients/:clientId/keys | metadata only |
| POST | /admin/tenants/:tenantId/keys/:keyId/rotate | optional `{expiresInSeconds}`; revokes old atomically |
| DELETE | /admin/tenants/:tenantId/keys/:keyId | revoke |
| POST | /admin/tenants/:tenantId/policies | `{scope,targetId,algorithm,capacity,refillMilliPerSecond or windowMs}` |
| PUT | /admin/tenants/:tenantId/policies/:policyId | full policy configuration plus `expectedVersion` |

Scope is TENANT, CLIENT (targetId client UUID), or ENDPOINT (targetId endpoint UUID). Create all three before calling `/api/<registered-path>` with `X-API-Key: <issued key>`. No missing-policy bypass. Exact log counts one admitted request; other algorithms apply endpoint weight to all applicable scopes. Invalid cost above a weighted quota capacity fails closed. Shadow and configurable failure modes were added in Milestone 4; see [resilience](milestone-4-resilience.md). Dynamic updates support capacity and token rate, not algorithm/window changes. Updating version does not rotate the quota key. `X-RateLimit-Remaining` is a conservative minimum remaining number of requests at the current endpoint cost; `X-RateLimit-Accuracy` is exact or approximate. `429` includes Retry-After seconds and no-store. An upstream failure after admission consumes the admitted quota, intentionally.

## Concurrency and failure model

See ADR 003. Shared tenant row lock through authentication, DB policy read and Redis eval; exclusive lock for all control changes. API key revocation/expiration checked from PostgreSQL; operator is local deployment administrator, not a tenant RBAC user. Version changes are conservative and never grant a new full bucket merely by changing version. Old algorithm/window settings cannot be changed in place. All three scopes are previewed before any usage deduction, one Lua EVALSHA or NOSCRIPT fallback. Correctness depends on Redis not losing state through eviction/restart; recovery/failure strategies are Milestone 4. No claims of tested Redis atomicity until the real suites pass.

## Reproduce verification

With dedicated project Redis and PostgreSQL running in a normal terminal:

```powershell
npm run test:m3
```

Creates/migrates only `limitgate_m3_test` in the dedicated local PostgreSQL server. Test fixtures persist in that isolated database because audit rows are append-only. Redis tests use unique tenant keys and clean only their own keys. `npm run test:m3 -- --postgres-only` does not require Redis. Existing project DB is not used for test data. No package installs or script approvals needed.

## Actual verification (2026-12-28)

- Regular tests: 49 passing; ESLint and all five workspace type checks passed.
- PostgreSQL 18.7 separate project-local test cluster on port 55433 (existing instance port inaccessible in this session); Prisma migration applied, DB integration and operator lifecycle verified. Test cluster stopped after verification. Five real PostgreSQL tests passed, including one real HTTP proxy test with mocked Redis transport and one real authentication/policy test with mocked Redis transport.
- Real Redis tests: 14 scenarios across standalone and mixed hierarchy, zero executed because connection hook failed (`Connection is closed`). Combined PostgreSQL + Redis two-gateway suite: 2 scenarios skipped for same Redis connection failure. Do not claim actual Redis enforcement or two-gateway correctness. Run from authorized terminal and fix failures before Milestone 4.
- No deployment, publishing, payments, or install-script approvals. Basic proxy timeout/body bounds are present; circuit breaker, concurrency/backpressure, shadow mode, fallback, metrics, dashboards and benchmarks remain future milestones.
