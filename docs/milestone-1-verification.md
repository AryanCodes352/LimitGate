# Milestone 1 verification â€” 2026-12-28

## Passed

- Root `package-lock.json` generated using offline cache (`npm install --package-lock-only --offline --ignore-scripts --no-audit --no-fund`). Five workspace links are recorded in the lockfile.
- 423 packages installed in a private, no-workspaces staging directory from the local npm cache. Dependencies moved to this project's ignored `node_modules`; shared/database workspace packages copied locally for checks because npm's normal workspace symlinks fail with EPERM. This is a verification-only installation, not a successful root `npm ci`; transitive layout differs from the root lockfile.
- Prisma 7.10.1 schema validation and client generation passed using a local copy of the cached schema-engine binary (global cache timestamp writes are denied).
- Real PostgreSQL 18.7 TCP connectivity passed on project-isolated port 55432; migration `202612270001_init` applied via Prisma Migrate and recorded in `_prisma_migrations`. A repeat run reported no pending migrations. The validation instance was stopped afterward. Compose declares PostgreSQL 17, which has not been separately exercised.
- Actual gateway dependency probe with PostgreSQL up and Redis absent returned `not_ready`, `postgres: up`, `redis: down`, exit 1 as expected.
- ESLint: passed, zero errors.
- TypeScript: all five workspaces passed (`dashboard`, `gateway`, `mock-upstream`, `database`, `shared`).
- Vitest: 2 files, 10 tests passed. Four HTTP contract tests use injected dependency status and are not real Redis tests.

## Unresolved environment blockers

- Git initialization: `.git` is protected read-only by the workspace sandbox; `git init -b main` returns permission denied.
- Standard workspace install: real npm workspaces require links, but Windows/sandbox returns EPERM creating `node_modules/@limitgate/shared`. Registry also returns ENOTFOUND in this session; normal `npm ci` is required in a permitted terminal.
- Redis: Docker/Compose, Redis server and usable WSL are unavailable in this session; WSL returns access denied. No real Redis PING or full readiness has passed. Do not use a Redis mock as evidence.
- Docker Compose startup is not yet verified.

## To complete the gate

In a normal local terminal with network and workspace permission, after installing/starting a free local Docker/Compose runtime:

```powershell
cd C:\Users\aryan\Desktop\GateLimit
git init -b main
npm ci
npm run infra:up
npm run db:validate
npm run db:generate
npm run db:migrate
npm run verify:connectivity
npm run lint
npm run typecheck
npm test
```

Require `ready`, `postgres: up`, `redis: up`, normal workspace installation, and successful Git status before Milestone 2. No deployment, publishing or spending; no other project resources modified or running services reused.

### WSL alternative (checked again 2026-12-28)

`wsl.exe` is installed, but `wsl --status` and `wsl --list --verbose` both return `Wsl/E_ACCESSDENIED` from this session. Git initialization still returns permission denied; npm registry DNS still returns ENOTFOUND. The existing isolated PostgreSQL cluster is intact and stopped. No permission restrictions were changed.

Prepared `scripts/complete-milestone1.ps1` and `scripts/start-redis-wsl.sh` to start a dedicated WSL Redis on loopback port 56379, reject an unrelated Redis instance, reuse the existing isolated native PostgreSQL cluster on port 55432, initialize Git, perform normal npm CI and run the full verification checklist. No Docker is needed for this alternative. The PowerShell parser check passed; execution and Bash syntax verification remain blocked by the environment. In an authorized regular Windows terminal, run `./scripts/complete-milestone1.ps1` (or pass `-Distro Ubuntu` if that is your installed distro). If Redis is missing from an Ubuntu/Debian distro, install the free `redis-server` and `redis-tools` packages normally before retrying. Do not disable security settings.

### Follow-up: normal workspace install and Git

User executed the local setup script. Git repository now exists and `git status --short` passed. `npm ls --workspaces --depth=0` verified all five workspace junctions and installed dependencies. User-provided setup output reported Redis PONG and native PostgreSQL startup, but this session cannot reach either service: real dependency probe returned `not_ready` (both down), and WSL access remains denied. Do not represent current connectivity as independently verified.
