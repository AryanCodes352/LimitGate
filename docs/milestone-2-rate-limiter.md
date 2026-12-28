# Milestone 2 — standalone atomic rate-limiting algorithms

## Contract

`RedisLimiter.consume(identity, policy, cost, requestId?)` returns `{ allowed, remaining, retryAfterMs, evaluatedAtMs, algorithm, accuracy }`. A denied decision is not an exception; Redis errors, invalid input and incompatible live-policy configuration are errors. `remaining` is whole quota units, not necessarily the number of weighted requests. Retry time is the earliest estimated retry in the absence of competing traffic, not a reservation. Redis server time is authoritative, rounded to milliseconds; backwards clocks are clamped using persisted last time. Redis 7+ is the target.

| Algorithm | Decision semantics | Space | Work / request |
|---|---|---|---|
| Token bucket | exact integer microtoken balance at millisecond resolution; weighted | O(1) | O(1) |
| Sliding log | exact count of unit-cost admitted requests in (now - W, now] | O(N), capacity <= 10,000 | O(log N + M) for M expired entries |
| Sliding counter | weighted two-bucket estimate; can over/under-estimate strict rolling count | O(1) | O(1) |

The token bucket uses 1,000,000 microtokens per token and integer milli-tokens per second. For rate `r` milli-tokens/second, elapsed milliseconds times `r` is microtokens; cap elapsed before multiplication (avoids overflow). Counter uses integer scaled comparisons, capacity * window <= 86,400,000,000,000. All inputs are validated in both TypeScript and Lua. TTLs last at least the full refill or window history; slow refill can imply a long legitimate TTL. Denied requests do not deduct any quota. The log uses a unique server-generated request ID as sorted-set member, and removes entries with score <= the lower bound. Duplicate active request IDs error rather than double-counting. Request IDs are not an end-to-end idempotency mechanism.

State keys: `limitgate:v1:{tenantId}:policy:policyId:state` and optional `:events`. Both share a tenant hash tag; keys do not contain the version or algorithm. Active state rejects incompatible version/configuration, preventing a version-suffix reset. Once state fully expires, authoritative policy resolution must reject stale versions (Milestone 3); dynamic transition and version fencing are not implemented yet. This is a standalone per-policy evaluator, not hierarchical all-or-nothing multi-policy enforcement. Shadow, failure handling and HTTP integration are deferred. Redis scripts are atomic with respect to concurrent commands, but Redis does not roll back writes after arbitrary runtime failures. Use dedicated no-eviction Redis and valid state; no blind retry on ambiguous failures, including timeouts. `NOSCRIPT` is the only wrapper retry; configure ioredis with no offline queue/automatic command resend.

## Reproduction

`npm test` runs regular unit and HTTP contract tests. `npm run test:redis` runs only real Redis integration tests, requires dedicated local Redis on port 56379, and fails if disconnected. The suite uses two independent Redis connections (not two gateways), UUID-prefixed test tenants and only deletes their own keys; no global flush. It checks concurrent admission, weighted requests, clock rollback, sorted-set uniqueness and boundaries, TTL expiry, counter rollover/weighted estimate, tenant isolation and live-version mismatch. No production or cloud load tests.

## Actual verification on 2026-12-28

- Git status and all five npm workspace links/dependencies verified.
- ESLint: passed. TypeScript: all five workspaces passed after fixing a test harness type. Regular Vitest: 3 files, 30 tests passed (20 new limiter contract tests, 10 foundation tests).
- Real Redis test attempt: suite failed in connection hook (`Connection is closed`), 12 scenarios skipped by Vitest; **zero real Lua scenarios verified in this session**. WSL returned E_ACCESSDENIED; user setup output had previously reported PONG. Run `npm run test:redis` in the authorized local terminal with dedicated Redis running. Do not advance to Milestone 3 until the Redis suite passes.
- No benchmark claims, deployment, publishing, or spending.

## npm lifecycle review

`npm install-scripts ls` reported three unapproved hooks: Prisma 7.10.1 preinstall (Node compatibility entry), @prisma/engines 7.10.1 postinstall (downloads schema engine), esbuild 0.28.2 postinstall (native binary preparation/version check, network download fallback). Reviewed local entry points; no approval requested or granted. Existing optional native packages and local Prisma schema-engine copy were sufficient for generation, typecheck and tests. No allowScripts settings were changed, no new dependencies installed. Revisit only if a reproducible installation/build requires an individual hook.
