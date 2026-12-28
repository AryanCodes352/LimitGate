# Architecture — implemented foundation and Milestone 3 design

Implemented: local infrastructure, health checks, persistence schema, standalone and hierarchical quota engine, operator control plane, API key authentication and restricted loopback proxy. Redis integration remains unverified. Failure policies, bounded fallback, shadow evaluation, circuit breakers, backpressure and bounded process-local metrics are implemented; real Redis integration remains pending. Dashboard and benchmarks are planned.

```mermaid
flowchart LR
  Client --> G[Gateway]
  G --> H[Health endpoints implemented]
  H --> P[(PostgreSQL)]
  H --> R[(Redis)]
  G --> A[Authentication and policy resolver]
  A --> L[Atomic hierarchical limiter]
  L --> R
  L -. Redis unavailable .-> F[Bounded local fallback or OPEN/CLOSED]
  L -- allowed --> B[Backpressure and circuit breaker]
  B --> U[Allowlisted upstream]
  G --> M[Operator metrics]
  Dashboard -. future admin API .-> G
```

## Implemented request sequence (Redis integration pending)

```mermaid
sequenceDiagram
  participant C as Client
  participant G as Gateway
  participant P as Policy resolver
  participant R as Redis Lua
  participant U as Allowlisted upstream
  C->>G: API request
  G->>P: Resolve authenticated tenant, route and policy versions
  P-->>G: Stable quota IDs and validated policies
  G->>R: Evaluate all hierarchical quotas
  alt Any enforced quota denies
    R-->>G: Denied, no enforced deductions
    G-->>C: 429 / Retry-After
  else All quotas pass
    R-->>G: Atomically commit quota state
    G->>U: Bounded upstream request
    U-->>G: Response
    G-->>C: Response
  end
```

A circuit-breaker or concurrency rejection is 503, not 429. Future timeout policy must explicitly handle ambiguous Redis writes. No unrestricted proxy will be introduced.

## Database ER diagram

```mermaid
erDiagram
  TENANT ||--o{ CLIENT : owns
  CLIENT ||--o{ API_KEY : authorizes
  TENANT ||--o{ ENDPOINT : exposes
  UPSTREAM ||--o{ ENDPOINT : serves
  TENANT ||--o{ POLICY : owns
  CLIENT |o--o{ POLICY : scopes
  ENDPOINT |o--o{ POLICY : scopes
  POLICY ||--o{ POLICY_VERSION : versions
  POLICY |o--o| POLICY_VERSION : active
  TENANT ||--o{ AUDIT_EVENT : records
```

Upstream mapping is administrative only. Endpoints map to server-selected upstream IDs and exact configured IPv4 loopback origins; no arbitrary forwarding, hostname lookup or redirects. The schema alone does not prevent SSRF; validation is also enforced at request time.
