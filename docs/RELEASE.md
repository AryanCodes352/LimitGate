# Release and free deployment runbook

Status: v0.1.0 published at [GitHub](https://github.com/AryanCodes352/LimitGate) and [live on Render](https://limitgate.onrender.com). See README for the verified deployed commit and live smoke evidence. The candidate-stage table below is retained as historical evidence, not the current release status.

## Gate 1 — local verification

In a normal PowerShell terminal with existing dedicated LimitGate dependencies available:

```powershell
npm run bench:endurance
npm run test:browser
npm audit
npm run test:m4
npm run build
```

Both owner endurance reports are already archived; no further endurance retry is required. Keep the latest latency target failure. Do not optimize endlessly or weaken thresholds. Stop release on high/critical dependency advisories or security/correctness failures. Record endurance results and constraints. Browser fixtures test UI functionality only; they are not live telemetry. Capture screenshots with no visible operator token, API key, account data or connection URL.

## Gate 2 — public GitHub repository

Check `git status --short` and the staged change list; verify secrets are ignored and raw evidence contains no credentials. Use a new dedicated LimitGate repo under your account. Do not modify other projects. The workspace's Git metadata is read-only to the assistant; the owner must perform local Git commands. After creating an empty public repo (no generated README), use the actual repository URL:

```powershell
git add --all
git diff --cached --stat
git commit -m "Release LimitGate portfolio v0.1.0"
git branch -M main
git remote add origin https://github.com/AryanCodes352/LimitGate.git
git push -u origin main
```

Use the URL only if that is the repository you created. Do not force-push. Public standard GitHub-hosted CI uses isolated test dependencies; confirm free standard runners and disable any paid runners or auto upgrades. CI has read-only repository permission and no cloud deployment credentials; require passing CI before deployment. Docker build and browser verification remain unverified in the assistant's restricted session.

## Gate 3 — zero-cost deployment

- Public plan availability rechecked on 28 Dec 2026: Render grants 750 free instance-hours per workspace, Neon Free includes 100 CU-hours per project and 1 GB/project (20 GB total across the account), GitHub standard hosted runners are free for public repositories. Actual account and workspace billing have NOT been verified. Check current [Render free limits](https://render.com/docs/free), [Neon plans](https://neon.com/pricing) and, only if needed, [Upstash pricing](https://upstash.com/pricing/redis). Confirm actual account billing and quota before creating anything.
- Create a dedicated free Render workspace/service that does not compete with Pairpad or other projects for the shared 750 free instance-hours. Use Free instance, single process, no payment method, no paid disk, no paid database, auto-deploy OFF. If a payment method or paid plan is required, stop. Free web services may sleep; expect cold starts and quota-state loss in embedded mode.
- Separate dedicated Neon Free project, no card, not a shared database; use the direct PostgreSQL connection, with sslmode=verify-full, passed as a secret. Verify account free quotas. Render's free PostgreSQL database is not used.
- Default proposed demo: explicit embedded Redis (32 MiB maxmemory, no eviction, loopback only), ephemeral on restart, no distributed enforcement across replicas. Optional dedicated TLS Redis Free only after confirming no card / auto-upgrade and sufficient free quota; never use an existing project resource. Upstash warns adding a card upgrades free resources; do not add one. No automatic switching from remote Redis to embedded Redis.
- Configure Docker environment variables privately in Render (never commit secrets):

| Variable | Value |
|---|---|
| DATABASE_URL | Dedicated Neon direct TLS URL with sslmode=verify-full |
| LIMITGATE_ADMIN_TOKEN | Fresh cryptographically random 64-character hexadecimal secret |
| LIMITGATE_UPSTREAM_ORIGINS | http://127.0.0.1:4101 |
| LIMITGATE_EMBEDDED_REDIS | 1 |
| REDIS_URL | redis://127.0.0.1:56379 |

For hosted Redis instead, set embedded to 0 and use dedicated rediss:// URL as a secret. Generate an operator token privately with Node crypto.randomBytes(32).toString('hex'); never paste it into Git, screenshots or chat. Do not use the illustrative CI credential in deployment. Docker entrypoint validates configuration before migration; non-root runtime serves React and gateway on one origin, with loopback-only mock upstream. Anonymous requests to admin/API are denied; API/admin globally limited to 5 requests/sec, burst 10; public readiness cached 15s. This protects the demo from routine traffic, not volumetric attacks; the demo is operator-only, not an unrestricted public proxy.

## Gate 4 — smoke and release

After correctly configured free deployment, verify HTTPS root and /health/live, /health/ready, anonymous /admin denial, operator login, one authorized request against the demo upstream, unknown path fails closed, and credential revocation. Confirm no unexpected billing, no public credentials, no external arbitrary upstream, and no service in another project modified. No k6 or stress tests against hosted free tiers. Record actual output, CI commit URL, screenshot and live URL in README. Publication is not complete until these exist.

Public demo is intentionally not a production SLA; keep measured local throughput separate from demo admission limits.

## Historical release candidate verification (28 December 2026)

| Check | Observed outcome |
|---|---|
| Unit tests, including public admission/readiness/static security checks | 69/69 passed across 7 files |
| Workspace type checking | Passed |
| Tool script type checking | Passed |
| ESLint | Passed |
| Production dashboard/workspace build | Passed |
| Candidate tree credential pattern scan | 158 candidates; zero matches; explicit local operator-token comparison if configured; not a full secret scanner |
| Git ignore | .env, local raw working reports, generated engine and test-results excluded |
| Endurance | Two completed owner-terminal runs: zero errors/drops, earlier 9.73 ms added p95 (pass), latest 13.70 ms (miss); both archived |
| npm audit | Registry DNS unavailable on recheck at 15:52 IST; owner audit interrupted; audit status not verified |
| Browser tests | Owner terminal reported 5/5 passing (10.4 s); restricted assistant launch failed before tests |
| Docker image / public CI | Not executed locally; Docker unavailable |
| GitHub / Render / Neon account and cloud smoke verification | Not done; no public repo configured or created, Git metadata read-only, no cloud resources provisioned |

The prepared CI also builds the Docker image, but passing the local TypeScript/dashboard build is not evidence that the container starts. No release tag, repo push, live URL, or live screenshot is claimed. All existing project cloud resources remain untouched. Actual cost incurred: Rs 0.



## Deployment-mode label

The dashboard reads the runtime instanceMode field from the gateway readiness response, including degraded readiness. Local development, hosted embedded Redis (single-instance and ephemeral), and hosted remote Redis are distinguished. Missing or unrecognized metadata displays “Instance mode unavailable”; no browser hostname inference is used. This does not expose connection strings or assert distributed guarantees.
