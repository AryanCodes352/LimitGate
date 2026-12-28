import { loadConfig } from './config.js';
import { dependencies } from './dependencies.js';
const deps = dependencies(loadConfig());
try {
  await deps.connect();
  const result = await deps.readiness();
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== 'ready') process.exitCode = 1;
} finally { await deps.close(); }
