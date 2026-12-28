import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { dependencies } from './dependencies.js';
const config = loadConfig();
const deps = dependencies(config);
await deps.connect();
const server = createApp(deps.readiness, deps.control).listen(config.port, '127.0.0.1', () => console.log(`LimitGate gateway on http://127.0.0.1:${config.port}`));
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  server.close();
  await deps.close();
}
process.once('SIGINT', () => { void shutdown(); });
process.once('SIGTERM', () => { void shutdown(); });
