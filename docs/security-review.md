# Security review — Milestone 5

Scope: local LimitGate API, dashboard, Redis/PostgreSQL enforcement contracts and benchmark harness. Not an external penetration test or security certification.

| Boundary | Control and evidence |
|---|---|
| Administrative API | Bearer credential required for all inventory, policies, keys, audit, metrics. Constant-time digest comparison. New HTTP tests verify denial before store access. |
| Credentials | 256-bit API key random secret, digest stored; key metadata and tenant inventory never include digest/raw key. PostgreSQL tests verify key lifecycle and audit immutability. Operator token is generated in ignored .env only if absent; no localStorage/sessionStorage. |
| Tenant isolation | Tenant resolved from verified API key; tenant-scoped relation queries; composite foreign keys; stable quota identity; existing real DB tests and user-reported distributed gate. |
| SSRF and proxy abuse | Exact configured literal IPv4 loopback origin allowlist, no arbitrary URLs, no query strings, canonical path, manual redirect blocking, no client cookies or authorization forwarded. Existing validation and HTTP integration tests cover these conditions. |
| Input and resource bounds | 32 KB admin JSON, 64 KB proxy body, no compressed request bodies, 1 MB upstream response, deadline/concurrency/circuit guards, bounded fallback and bounded inventory. HTTP test verifies oversized body never reaches admission. |
| Browser boundaries | API responses no-store for admin/proxy, nosniff, DENY framing, restrictive API-only CSP and no-referrer. No permissive CORS header. React text rendering; no dangerouslySetInnerHTML, external analytics or remote scripts. |
| Benchmark isolation | Literal loopback destinations, isolated test database, no public traffic, per-run credentials, no raw key in report. |

Residual risks: single shared operator secret with broad authority; no operator RBAC, interactive auth, admin brute-force throttle, TLS or public deployment hardening yet. Inventory limited to 100 rows per collection; no audit export/pagination. JSON API security headers do not protect an arbitrary external static dashboard host; deployment security must be reviewed separately. Redis fail-open/local modes intentionally weaken distributed quota guarantees; default remains closed. PostgreSQL shared locks and round trips add performance cost; actual benchmarks pending. No dependency CVE clearance: npm audit was attempted but DNS/network access blocked. Browser checks blocked at Chromium startup. No claim of external penetration testing or zero vulnerabilities.

## Advisory follow-up (2026-12-28)

User terminal npm audit found four high-severity findings tied to two underlying advisories: GHSA-7589-6fvf-x4pw (effect) and GHSA-f763-mv98-7rv9 (mysql2). Updated locked transitive dependencies via exact root overrides to effect 3.22.6 and mysql2 3.27.0, both above the respective patch floors 3.22.1 and 3.25.0. npm update used only the existing project npm cache with lifecycle scripts disabled. Prisma and @prisma/client remain at 7.10.1; no forced major upgrade. The advisory mechanism for mysql2 requires a MySQL server and vulnerable query mode; LimitGate uses PostgreSQL, but the transitive package is patched regardless. Dependency tree, generation, typecheck, build and PostgreSQL suite passed. Fresh npm audit remains blocked by registry DNS in the sandbox, so zero vulnerabilities cannot yet be claimed. Run npm audit in the normal terminal. See [Effect advisory](https://github.com/advisories/GHSA-7589-6fvf-x4pw) and [mysql2 advisory](https://github.com/advisories/GHSA-f763-mv98-7rv9).
