import { spawn, spawnSync } from 'node:child_process';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { Redis } from 'ioredis';
import { createDatabase } from '@limitgate/database';
import { createApp } from '../apps/gateway/src/app.js';
import { ControlStore } from '../apps/gateway/src/control/store.js';
import { HierarchicalLimiter } from '../apps/gateway/src/rate-limiter/hierarchical.js';
import { quotaKeys } from '../apps/gateway/src/rate-limiter/types.js';
import { BoundedFallback,ResilientLimiter } from '../apps/gateway/src/resilience/fallback.js';
import { Observability } from '../apps/gateway/src/resilience/metrics.js';
import { UpstreamGuard } from '../apps/gateway/src/resilience/upstream.js';
import { redisClientOptions } from '../apps/gateway/src/resilience/redis-options.js';
config({quiet:true});
const binary='k6';
if(spawnSync(binary,['version'],{stdio:'ignore',windowsHide:true}).status!==0){console.error('k6 binary unavailable on PATH. Install the free open-source k6 locally; no benchmark was run.');process.exit(1);}
const source=new URL(process.env.DATABASE_URL??'');
const redisUrl=new URL(process.env.REDIS_URL??'');
if(!['127.0.0.1','localhost'].includes(source.hostname)||!['55432','55433'].includes(source.port)||source.pathname!=='/limitgate'||redisUrl.protocol!=='redis:'||!['localhost','127.0.0.1'].includes(redisUrl.hostname)||redisUrl.port!=='56379')throw new Error('Dedicated local LimitGate services required');
source.pathname='/limitgate_m3_test';
const db=createDatabase(source.toString()),db2=createDatabase(source.toString());
const redis=new Redis(redisUrl.toString(),redisClientOptions),redis2=new Redis(redisUrl.toString(),redisClientOptions);
redis.on('error',()=>undefined);redis2.on('error',()=>undefined);
const servers:Server[]=[];const fixtures:{tenant:string;keyId:string;policies:string[];key:string}[]=[];
const runId=process.env.LG_RUN_ID??new Date().toISOString().replace(/[:.]/g,'-');if(!/^[0-9TZ-]{20,60}$/.test(runId))throw new Error('Invalid benchmark run ID');
const out=resolve('.local','benchmarks',runId);await mkdir(resolve('.local','benchmarks'),{recursive:true});await mkdir(out,{recursive:false});
type SummaryMetrics=Record<string,{values:Record<string,number>}>;
type Result={scenario:string;metrics:SummaryMetrics;[key:string]:unknown};
const report:{createdAt:string;scope:string;results:Result[];completed:boolean;workload?:{rate:number;seconds:number;preAllocatedVUs:number;maxVUs:number};targetCheck?:{gatewayAddedP95Ms:number;pass:boolean}}={createdAt:new Date().toISOString(),scope:'local; two independent Redis/DB clients and HTTP servers in one Node process',results:[],completed:false};
report.workload={rate:Number(process.env.LG_RATE||500),seconds:Number(process.env.LG_SECONDS||15),preAllocatedVUs:100,maxVUs:100};
function stageDeltas(before:ReturnType<Observability['timingSnapshot']>,after:ReturnType<Observability['timingSnapshot']>){return {upperBoundsMs:after.upperBoundsMs,counts:Object.fromEntries(Object.entries(after.counts).map(([key,counts])=>[key,counts.map((n,i)=>n-(before.counts[key as keyof typeof before.counts][i]??0))]))};}
async function serve(server:Server){servers.push(server);server.listen(0,'127.0.0.1');await once(server,'listening');const a=server.address();if(!a||typeof a==='string')throw new Error('No local port');return 'http://127.0.0.1:'+a.port;}
function close(s:Server){return new Promise<void>(r=>{s.close(()=>r());s.closeAllConnections();});}
const scenarios=['direct','gateway','shared','weighted','isolation','update','slow','circuit','outage'] as const;
type Scenario=typeof scenarios[number];
let store:ControlStore|undefined;
async function provision(origin:string,path:string,capacity:number,cost:number,refill:number){
 const t=await store!.createTenant({name:'benchmark-'+Date.now()});const c=await store!.createClient(t.id,{name:'benchmark'});const e=await store!.createEndpoint(t.id,{path,method:'GET',baseUrl:origin,cost});const key=await store!.issueKey(t.id,c.id,{expiresInSeconds:3600});const ids:string[]=[];
 const f={tenant:t.id,keyId:key.id,policies:ids,key:key.apiKey};fixtures.push(f);
 for(const [scope,targetId] of [['TENANT',undefined],['CLIENT',c.id],['ENDPOINT',e.id]] as const){const p=await store!.createPolicy(t.id,{scope,targetId,algorithm:'TOKEN_BUCKET',capacity,refillMilliPerSecond:refill});ids.push(p.id);}return f;
}
function runK6(env:NodeJS.ProcessEnv){return new Promise<number>((ok,fail)=>{const localEnv=Object.fromEntries(Object.entries(env).filter(([k])=>!/^K6_|^(HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|DATABASE_URL|REDIS_URL|LIMITGATE_ADMIN_TOKEN)$/i.test(k)));const child=spawn(binary,['run','--quiet','--no-usage-report','benchmarks/local.js'],{env:{...localEnv,NO_PROXY:'127.0.0.1,localhost'},stdio:['ignore','inherit','inherit'],windowsHide:true});child.on('error',fail);child.on('exit',code=>ok(code??1));});}
try{
 await Promise.all([db.$connect(),db2.$connect(),redis.connect(),redis2.connect()]);await db.$queryRaw`SELECT 1`;await redis.ping();
 const origin=await serve(createServer((req,res)=>{const send=(status:number)=>{if(!res.destroyed)res.writeHead(status,{'content-type':'application/json'}).end('{"ok":true}');};if(req.url==='/slow')setTimeout(()=>send(200),3500);else send(req.url==='/fail'?500:200);}));
 store=new ControlStore(db,new Set([origin]));
 const metricsA=new Observability(()=>undefined),metricsB=new Observability(()=>undefined);const adm=randomBytes(32).toString('hex');
 const ready=async()=>{const results=await Promise.allSettled([db.$queryRaw`SELECT 1`,redis.status==='ready'?redis.ping():Promise.reject(new Error('Redis down'))]);const postgres=results[0].status==='fulfilled'?'up' as const:'down' as const;const redisState=results[1].status==='fulfilled'?'up' as const:'down' as const;return {status:postgres==='up'&&redisState==='up'?'ready' as const:'not_ready' as const,postgres,redis:redisState};};
 const limiterA=new ResilientLimiter(new HierarchicalLimiter(redis),new BoundedFallback(),metricsA),limiterB=new ResilientLimiter(new HierarchicalLimiter(redis2),new BoundedFallback(),metricsB);
 const guardA=new UpstreamGuard(new Set([origin]),metricsA),guardB=new UpstreamGuard(new Set([origin]),metricsB);
 const a=await serve(createServer(createApp(ready,{store,limiter:limiterA,adminToken:adm,metrics:metricsA,guard:guardA})));
 const b=await serve(createServer(createApp(ready,{store:new ControlStore(db2,new Set([origin])),limiter:limiterB,adminToken:adm,metrics:metricsB,guard:guardB})));
 const requested=process.argv[2];if(requested&&requested!=='capacity'&&requested!=='endurance'&&!scenarios.includes(requested as Scenario))throw new Error('Unknown benchmark scenario');
 for(const scenario of scenarios.filter(s=>!requested||s===requested||(requested==='capacity'&&['direct','gateway','update'].includes(s))||(requested==='endurance'&&['direct','gateway'].includes(s)))){
   // Recovery/circuit cases are ordered last so prior failure state cannot affect throughput.
   const exact=['shared','weighted','isolation'].includes(scenario),cost=scenario==='weighted'?3:1,cap=exact?20:1_000_000;
   const path=scenario==='slow'?'/slow':scenario==='circuit'?'/fail':'/products';
   const f=await provision(origin,path,cap,cost,exact?1:1_000_000_000);
   const other=scenario==='isolation'?await provision(origin,path,cap,cost,1):f;
   const raw=resolve(out,scenario+'.json');const before=process.cpuUsage();const t=Date.now();let maxRss=process.memoryUsage().rss;
   const beforeCounters=metricsA.snapshot().counters;const stagesA=metricsA.timingSnapshot(),stagesB=metricsB.timingSnapshot();const eventLoop=monitorEventLoopDelay({resolution:10});eventLoop.enable();const sampler=setInterval(()=>{maxRss=Math.max(maxRss,process.memoryUsage().rss);},100);
   let update:ReturnType<typeof setTimeout>|undefined;let updateError:string|undefined;let updateTask:Promise<unknown>|undefined;
   if(scenario==='update')update=setTimeout(()=>{updateTask=store!.updatePolicy(f.tenant,f.policies[2]!,{expectedVersion:1,algorithm:'TOKEN_BUCKET',capacity:900000,refillMilliPerSecond:1000000000}).catch(()=>{updateError='policy update failed';});},1500);
   if(scenario==='outage')redis.disconnect();
   let exit:number;
   try{exit=await runK6({...process.env,LG_SCENARIO:scenario,LG_GATEWAY_A:a,LG_GATEWAY_B:b,LG_UPSTREAM:origin,LG_KEY_A:f.key,LG_KEY_B:other.key,LG_SUMMARY:raw});}
   finally{eventLoop.disable();clearInterval(sampler);if(update)clearTimeout(update);await updateTask;if(scenario==='update'&&!updateTask)updateError='policy update did not execute';if(scenario==='outage')await redis.connect();}
   let recovery: boolean|null=null;
   if(scenario==='outage'){const res=await fetch(a+'/api/products',{headers:{'x-api-key':f.key}});recovery=res.status===200&&res.headers.get('x-ratelimit-source')==='redis';await res.body?.cancel();}
   const afterCounters=metricsA.snapshot().counters;
   const counterDeltas=Object.fromEntries(Object.entries(afterCounters).map(([key,value])=>[key,value-(beforeCounters[key as keyof typeof beforeCounters]??0)]));
   const summary=JSON.parse(await readFile(raw,'utf8')) as {metrics:SummaryMetrics};
   const accepted=summary.metrics.accepted_requests?.values.count??0,denied=summary.metrics.quota_denials?.values.count??0;
   const max=exact?Math.floor(cap/cost)*(scenario==='isolation'?2:1):null;
   const each=Math.floor(cap/cost);const nA=summary.metrics.accepted_tenant_a?.values.count??0,nB=summary.metrics.accepted_tenant_b?.values.count??0;
   const quotaViolations=max===null?null:Math.max(0,nA-each)+(scenario==='isolation'?Math.max(0,nB-each):0);
   const unintended=max===null?null:Math.max(0,each-nA)+(scenario==='isolation'?Math.max(0,each-nB):0);
   report.results.push({scenario,exitCode:exit,raw:scenario+'.json',accepted,acceptedTenantA:nA,acceptedTenantB:nB,denied,exactQuotaViolations:quotaViolations,unintendedRejections:unintended,wallMs:Date.now()-t,cpuMicros:process.cpuUsage(before),maxRssBytes:maxRss,updateError:updateError??null,recovery,counterDeltas,stageHistograms:{gatewayA:stageDeltas(stagesA,metricsA.timingSnapshot()),gatewayB:stageDeltas(stagesB,metricsB.timingSnapshot())},eventLoopDelayMs:eventLoop.count?{p95:eventLoop.percentile(95)/1e6,p99:eventLoop.percentile(99)/1e6,max:eventLoop.max/1e6}:null,metrics:summary.metrics});
   if(exit!==0||quotaViolations||unintended||updateError||recovery===false||(scenario==='outage'&&accepted!==0))process.exitCode=1;
   await writeFile(resolve(out,'report.json'),JSON.stringify(report,null,2));
   if(scenario==='slow'||scenario==='circuit')await delay(10500);
 }
 const direct=report.results.find(r=>r.scenario==='direct'),gateway=report.results.find(r=>r.scenario==='gateway');
 const d=direct?.metrics.http_req_duration?.values['p(95)'],g=gateway?.metrics.http_req_duration?.values['p(95)'];
 if(d!==undefined&&g!==undefined){const delta=g-d;report.targetCheck={gatewayAddedP95Ms:delta,pass:delta<10};if(delta>=10)process.exitCode=1;}
 report.completed=true;
}finally{
 await Promise.all(servers.map(close));
 for(const f of fixtures){await store?.revokeKey(f.tenant,f.keyId).catch(()=>undefined);if(redis.status==='ready')for(const policyId of f.policies)await redis.del(...quotaKeys({tenantId:f.tenant,policyId}),...quotaKeys({tenantId:f.tenant,policyId},true)).catch(()=>undefined);}
 redis.disconnect();redis2.disconnect();await Promise.all([db.$disconnect(),db2.$disconnect()]);await writeFile(resolve(out,'report.json'),JSON.stringify(report,null,2));console.log('Local benchmark report: '+out);
}
