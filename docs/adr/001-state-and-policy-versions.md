# ADR 001: Authoritative quota state and policy versions

Status: Accepted design; runtime enforcement deferred to Milestones 2–3.

PostgreSQL stores stable policy identities and immutable versions; Redis stores quota state. Policy version is metadata, not a quota key suffix. Version changes cannot create a fresh allowance. For changes in rate/capacity that can preserve state, rebase atomically at the effective update time and cap remaining tokens. For incompatible algorithm/window changes, reject the update while the existing window is active or perform an explicitly conservative transition. Redis state must record applied version and reject stale configurations; details will be tested before enabling policy mutation.

All enforced scopes for a request are evaluated and committed in one Lua script using a shared tenant Redis Cluster hash tag. Calculate before mutating quota usage; if any enforced scope denies, commit no usage deductions. Shadow state is isolated from enforced keys. Clock, numerical bounds, retry-after and TTL semantics require unit and real Redis integration tests.
