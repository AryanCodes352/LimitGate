import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { config } from 'dotenv';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { HierarchicalLimiter } from '../rate-limiter/hierarchical.js';
import { quotaKeys } from '../rate-limiter/types.js';
import { ControlStore } from './store.js';
import { testDatabase } from './test-db.js';
config({quiet:true});
const url=new URL(process.env.REDIS_URL??'redis://127.0.0.1:56379');if(url.protocol!=='redis:'||!['127.0.0.1','localhost'].includes(url.hostname)||url.port!=='56379')throw new Error('Dedicated local Redis required');
const opts={lazyConnect:true,enableOfflineQueue:false,autoResendUnfulfilledCommands:false,retryStrategy:()=>null,connectTimeout:1500,commandTimeout:5000,maxRetriesPerRequest:0};
const redisA=new Redis(url.toString(),opts);const redisB=new Redis(url.toString(),opts);redisA.on('error',()=>undefined);redisB.on('error',()=>undefined);
const dbA=testDatabase(),dbB=testDatabase();const admin=randomBytes(32).toString('hex');const servers:Server[]=[];const tenantIds:string[]=[];let gatewayA='',gatewayB='',origin='';
async function start(server:Server){servers.push(server);server.listen(0,'127.0.0.1');await once(server,'listening');const addr=server.address();if(!addr||typeof addr==='string')throw new Error('Expected local TCP port');return `http://127.0.0.1:${addr.port}`;}
async function close(server:Server){await new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections();});}
beforeAll(async()=>{
  await Promise.all([dbA.$connect(),dbB.$connect(),redisA.connect(),redisB.connect()]);expect(await redisA.ping()).toBe('PONG');expect(await redisB.ping()).toBe('PONG');
  origin=await start(createServer((req,res)=>{if(req.url==='/redirect'){res.writeHead(302,{Location:'http://169.254.169.254/'});res.end();return;}res.writeHead(200,{'Content-Type':'application/json','Set-Cookie':'should-not-forward=1'});res.end(JSON.stringify({ok:true,receivedApiKey:!!req.headers['x-api-key'],receivedAuthorization:!!req.headers.authorization,receivedCookie:!!req.headers.cookie}));}));
  const ready=async()=>({status:'ready' as const,postgres:'up' as const,redis:'up' as const});
  // Each independent HTTP server has its own DB and Redis client.
  gatewayA=await start(createServer(createApp(ready,{store:new ControlStore(dbA,new Set([origin])),limiter:new HierarchicalLimiter(redisA),adminToken:admin})));
  gatewayB=await start(createServer(createApp(ready,{store:new ControlStore(dbB,new Set([origin])),limiter:new HierarchicalLimiter(redisB),adminToken:admin})));
});
afterAll(async()=>{try{if(redisA.status==='ready'){for(const tenantId of tenantIds){const policies=await dbA.policy.findMany({where:{tenantId}});for(const p of policies)await redisA.del(...quotaKeys({tenantId,policyId:p.id}),...quotaKeys({tenantId,policyId:p.id},true));}}}finally{await Promise.all(servers.map(close));redisA.disconnect();redisB.disconnect();await Promise.all([dbA.$disconnect(),dbB.$disconnect()]);}});
async function manage(path:string,method:string,body?:unknown,base=gatewayA){const res=await fetch(`${base}/admin${path}`,{method,headers:{authorization:`Bearer ${admin}`,'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:res.status,body:await res.json() as Record<string,unknown>};}
async function create(path:string,body:unknown){const res=await manage(path,'POST',body);expect(res.status).toBe(201);return res.body;}
function str(body:Record<string,unknown>,key:string){const val=body[key];if(typeof val!=='string')throw new Error(`Missing ${key}`);return val;}
const token={algorithm:'TOKEN_BUCKET',refillMilliPerSecond:1};
async function provision(path='/products',capacities=[10,5,2]){
  const tenant=str(await create('/tenants',{name:'m3-e2e'}),'id');tenantIds.push(tenant);const client=str(await create(`/tenants/${tenant}/clients`,{name:'client'}),'id');const endpoint=str(await create(`/tenants/${tenant}/endpoints`,{method:'GET',path,baseUrl:origin}),'id');
  const key=await create(`/tenants/${tenant}/clients/${client}/keys`,{});const policyIds:string[]=[];
  for(const [i,scope] of ['TENANT','CLIENT','ENDPOINT'].entries()){policyIds.push(str(await create(`/tenants/${tenant}/policies`,{...token,capacity:capacities[i],scope,...(scope==='TENANT'?{}:{targetId:scope==='CLIENT'?client:endpoint})}),'id'));}
  return {tenant,client,endpoint,keyId:str(key,'id'),apiKey:str(key,'apiKey'),policyIds};
}
function call(base:string,key:string,path='/products'){return fetch(`${base}/api${path}`,{headers:{'x-api-key':key,authorization:'Bearer must-not-forward',cookie:'a=b'}});}
describe('real two-gateway PostgreSQL + Redis HTTP integration',()=>{
  it('enforces shared hierarchical quota without partial deductions, updates live without reset, and isolates tenants',async()=>{
    const f=await provision();const responses=await Promise.all(Array.from({length:20},(_,i)=>call(i%2?gatewayA:gatewayB,f.apiKey)));expect(responses.filter(r=>r.status===200)).toHaveLength(2);expect(responses.filter(r=>r.status===429)).toHaveLength(18);
    const denied=responses.find(r=>r.status===429)!;expect(Number(denied.headers.get('Retry-After'))).toBeGreaterThan(0);expect(denied.headers.get('X-RateLimit-Accuracy')).toBe('exact');
    const success=responses.find(r=>r.status===200)!;expect(success.headers.get('set-cookie')).toBeNull();expect(await success.json()).toEqual({ok:true,receivedApiKey:false,receivedAuthorization:false,receivedCookie:false});await Promise.all(responses.filter(r=>r!==success).map(r=>r.arrayBuffer()));
    for(const [i,expected] of [8,3,0].entries()){const state=quotaKeys({tenantId:f.tenant,policyId:f.policyIds[i]!})[0];expect(Math.floor(Number(await redisA.hget(state,'tokens'))/1_000_000)).toBe(expected);}
    expect((await manage(`/tenants/${f.tenant}/policies/${f.policyIds[2]}`,'PUT',{...token,capacity:4,expectedVersion:1},gatewayB)).status).toBe(200);expect((await call(gatewayA,f.apiKey)).status).toBe(429);expect(await redisA.hget(quotaKeys({tenantId:f.tenant,policyId:f.policyIds[2]!})[0],'version')).toBe('2');
    const another=await provision();expect((await call(gatewayB,another.apiKey)).status).toBe(200);
    const rotated=await manage(`/tenants/${f.tenant}/keys/${f.keyId}/rotate`,'POST',{});expect(rotated.status).toBe(201);expect((await call(gatewayB,f.apiKey)).status).toBe(401);expect((await call(gatewayB,str(rotated.body,'apiKey'))).status).toBe(429);
  });
  it('denies unauthenticated admin, unknown routes, injected path and upstream redirects',async()=>{
    const f=await provision('/redirect');expect((await fetch(`${gatewayA}/admin/tenants`,{method:'POST'})).status).toBe(401);expect((await call(gatewayA,f.apiKey,'/unknown')).status).toBe(404);expect((await call(gatewayA,f.apiKey,'/redirect?url=http://evil.test')).status).toBe(400);expect((await call(gatewayA,f.apiKey,'/redirect')).status).toBe(502);expect((await call(gatewayA,'invalid')).status).toBe(401);
  });
});
