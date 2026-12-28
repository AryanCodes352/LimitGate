# LimitGate project instructions

- Implement only the milestone requested; never deploy or publish without explicit permission.
- Keep expenditure ₹0. Never add paid APIs, payment methods, subscriptions or upgrades.
- Do not edit, reuse running services from, or deploy to Pairpad, ReviewPilot or LedgerLab resources.
- Use strict TypeScript, npm workspaces, Prisma/PostgreSQL, Redis Lua, and tests for behavior.
- Ensure tenant isolation, stable quota identity, atomic all-or-nothing quota decisions and explicit approximate vs exact algorithm semantics.
- Fail closed for unknown upstreams; never introduce an arbitrary URL proxy or trust user-supplied tenant identity.
- Never claim untested features or fabricate metrics. Load-test locally only. Report blockers, failed tests and actual measurements.
- Keep secrets outside Git; do not print credentials or raw API keys in logs.
- Prefer reproducible commands, concise explanations, and original dashboard visuals.
