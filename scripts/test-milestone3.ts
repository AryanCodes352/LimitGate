import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { Client } from 'pg';
config({quiet:true});
const source=new URL(process.env.DATABASE_URL??'');
if(!['localhost','127.0.0.1'].includes(source.hostname)||!['55432','55433'].includes(source.port)||source.pathname!=='/limitgate') throw new Error('Expected the dedicated local LimitGate PostgreSQL instance');
const client=new Client({connectionString:source.toString(),connectionTimeoutMillis:1500});
try { await client.connect();const exists=await client.query("SELECT 1 FROM pg_database WHERE datname='limitgate_m3_test'");if(!exists.rowCount)await client.query('CREATE DATABASE limitgate_m3_test'); }finally{await client.end();}
source.pathname='/limitgate_m3_test';const env={...process.env,DATABASE_URL:source.toString(),LIMITGATE_TEST_DATABASE_URL:source.toString()};
const engine=resolve('.local/schema-engine.exe');if(existsSync(engine))Object.assign(env,{PRISMA_SCHEMA_ENGINE_BINARY:engine});
function run(args:string[]){const result=spawnSync(process.execPath,args,{env,stdio:'inherit',windowsHide:true});return result.status??1;}
if(run(['node_modules/prisma/build/index.js','migrate','deploy','--config','packages/database/prisma.config.ts'])!==0)process.exit(1);
const results=[run(['node_modules/vitest/vitest.mjs','run','--config','vitest.postgres.config.ts'])];
if(!process.argv.includes('--postgres-only')){results.push(run(['node_modules/vitest/vitest.mjs','run','--config','vitest.redis.config.ts']),run(['node_modules/vitest/vitest.mjs','run','--config','vitest.gateway.config.ts']));}
process.exitCode=results.some(x=>x!==0)?1:0;
