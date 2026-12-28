import { config } from 'dotenv';
import { fileURLToPath } from 'node:url';
import { port } from '@limitgate/shared';
config({ path: fileURLToPath(new URL('../../../.env', import.meta.url)), quiet: true });
function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable: ${name}`);
  return value;
}
function bounded(name:string, fallback:number, min:number,max:number){const raw=process.env[name];const value=raw===undefined||raw===''?fallback:Number(raw);if(!Number.isSafeInteger(value)||value<min||value>max)throw new Error(`Invalid ${name}`);return value;}
export function loadConfig() {
  const adminToken = process.env.LIMITGATE_ADMIN_TOKEN;
  if (adminToken && adminToken.length < 32) throw new Error('LIMITGATE_ADMIN_TOKEN must have at least 32 characters');
  const origins = new Set((process.env.LIMITGATE_UPSTREAM_ORIGINS ?? 'http://127.0.0.1:4101').split(',').map(x => x.trim()).filter(Boolean));
  return { adminToken, origins, fallbackEntries:bounded('LIMITGATE_FALLBACK_ENTRIES',1024,1,10000), fallbackBurst:bounded('LIMITGATE_FALLBACK_BURST',10,1,100), globalLimit:bounded('LIMITGATE_GLOBAL_CONCURRENCY',64,1,1000), upstreamLimit:bounded('LIMITGATE_UPSTREAM_CONCURRENCY',16,1,256), circuitThreshold:bounded('LIMITGATE_CIRCUIT_FAILURES',5,1,100), circuitResetMs:bounded('LIMITGATE_CIRCUIT_RESET_MS',10000,100,300000), databaseUrl: required('DATABASE_URL'), redisUrl: required('REDIS_URL'), port: port(process.env.GATEWAY_PORT, 4100) };
}
