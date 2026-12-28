# ADR 002: Local infrastructure boundary

Status: Accepted.

Use project-named Docker Compose services and named volumes, dedicated loopback-only ports 55432/56379 and no shared database credentials. PostgreSQL is durable configuration, Redis is authoritative for distributed quotas; a future bounded local fallback is single-instance only and not equivalent to distributed enforcement.

Cloud deployment is explicitly deferred. Verify current provider free-tier and avoid billing setup before any future deployment. No stress tests against cloud services.
