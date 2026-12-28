import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ControlStore } from './store.js';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { createApp } from '../app.js';
import { BoundedFallback, ResilientLimiter } from '../resilience/fallback.js';
import { Observability } from '../resilience/metrics.js';
import { UpstreamGuard } from '../resilience/upstream.js';
import { HierarchicalLimiter } from '../rate-limiter/hierarchical.js';
import { testDatabase } from './test-db.js';
const db=testDatabase();const store=new ControlStore(db,new Set(['http://127.0.0.1:4101']));
beforeAll(async()=>{await db.$connect();await db.$queryRaw`SELECT 1`;});afterAll(async()=>{await db.$disconnect();});
const token={algorithm:'TOKEN_BUCKET',capacity:10,refillMilliPerSecond:1};
describe('real PostgreSQL operator lifecycle',()=>{
  it('lists bounded operator inventory and tenant-scoped audit without returning key secrets',async()=>{
    const a=await store.createTenant({name:'m5-inventory-a'}),b=await store.createTenant({name:'m5-inventory-b'});
    const c=await store.createClient(a.id,{name:'private client'});const k=await store.issueKey(a.id,c.id,{});
    const list=await store.listTenants();expect(list.length).toBeLessThanOrEqual(100);expect(list.some(x=>x.id===a.id)).toBe(true);
    const detail=await store.tenantOverview(a.id);expect(detail.clients.map(x=>x.id)).toEqual([c.id]);expect((await store.tenantOverview(b.id)).clients).toEqual([]);
    const events=await store.listAudit(a.id);expect(events.every(x=>x.targetId!==b.id)).toBe(true);expect(events.map(x=>x.action)).toContain('KEY_ISSUED');
    expect(JSON.stringify({list,detail,events})).not.toContain(k.apiKey);expect(JSON.stringify({list,detail,events})).not.toContain('"digest"');
    await store.revokeKey(a.id,k.id);
  });

  it('issues, hashes, rotates and revokes keys, with append-only audit events',async()=>{
    const t=await store.createTenant({name:'m3-key-test'});const c=await store.createClient(t.id,{name:'client'});const a=await store.issueKey(t.id,c.id,{});
    const stored=await db.apiKey.findUniqueOrThrow({where:{id:a.id}});expect(stored.digest).not.toBe(a.apiKey);expect(stored.digest).toMatch(/^[0-9a-f]{64}$/);
    const list=await store.listKeys(t.id,c.id);expect(list[0]).not.toHaveProperty('digest');expect(list[0]).not.toHaveProperty('apiKey');
    const b=await store.rotateKey(t.id,a.id,{});expect(b.apiKey).not.toBe(a.apiKey);expect((await db.apiKey.findUniqueOrThrow({where:{id:a.id}})).revokedAt).not.toBeNull();
    await store.revokeKey(t.id,b.id);expect((await db.apiKey.findUniqueOrThrow({where:{id:b.id}})).revokedAt).not.toBeNull();
    const events=await db.auditEvent.findMany({where:{tenantId:t.id}});expect(events.map(e=>e.action)).toEqual(expect.arrayContaining(['KEY_ISSUED','KEY_ROTATED','KEY_REVOKED']));expect(JSON.stringify(events)).not.toContain(a.apiKey);await expect(db.auditEvent.update({where:{id:events[0]!.id},data:{action:'MUTATED'}})).rejects.toThrow();
  });
  it('enforces tenant scope and immutable, optimistic versioned updates',async()=>{
    const a=await store.createTenant({name:'m3-policy-a'});const b=await store.createTenant({name:'m3-policy-b'});const c=await store.createClient(a.id,{name:'client'});
    await expect(store.issueKey(b.id,c.id,{})).rejects.toMatchObject({status:404});await expect(store.createPolicy(b.id,{...token,scope:'CLIENT',targetId:c.id})).rejects.toMatchObject({status:404});
    const p=await store.createPolicy(a.id,{...token,scope:'TENANT'});await expect(store.updatePolicy(b.id,p.id,{...token,expectedVersion:1})).rejects.toMatchObject({status:404});
    const results=await Promise.allSettled([store.updatePolicy(a.id,p.id,{...token,capacity:5,expectedVersion:1}),store.updatePolicy(a.id,p.id,{...token,capacity:6,expectedVersion:1})]);expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    expect(await db.policyVersion.count({where:{policyId:p.id}})).toBe(2);expect((await db.policy.findUniqueOrThrow({where:{id:p.id}})).activeVersion).toBe(2);
    await expect(store.updatePolicy(a.id,p.id,{algorithm:'SLIDING_LOG',capacity:5,windowMs:60_000,expectedVersion:2})).rejects.toMatchObject({code:'INCOMPATIBLE_POLICY_UPDATE'});
  });
  it('holds the tenant lock through quota admission and re-checks revocation on the next request',async()=>{
    const t=await store.createTenant({name:'m5-lock-regression'});const c=await store.createClient(t.id,{name:'client'});const k=await store.issueKey(t.id,c.id,{});const e=await store.createEndpoint(t.id,{method:'GET',path:'/products',baseUrl:'http://127.0.0.1:4101'});
    await store.createPolicy(t.id,{...token,scope:'TENANT'});await store.createPolicy(t.id,{...token,scope:'CLIENT',targetId:c.id});await store.createPolicy(t.id,{...token,scope:'ENDPOINT',targetId:e.id});
    let entered!:()=>void,release!:()=>void;const inLimiter=new Promise<void>(r=>{entered=r});const gate=new Promise<void>(r=>{release=r});
    const consume=vi.fn(async()=>{entered();await gate;return {allowed:true,remainingRequests:1,retryAfterMs:0,evaluatedAtMs:100,approximate:false};});
    const admission=store.admit(k.apiKey,'GET','/products',{consume});await inLimiter;
    let revoked=false;const revoke=store.revokeKey(t.id,k.id).then(()=>{revoked=true});
    try{await new Promise(r=>setTimeout(r,100));expect(revoked).toBe(false);}finally{release();await Promise.all([admission,revoke]);}
    await expect(store.admit(k.apiKey,'GET','/products',{consume})).rejects.toMatchObject({status:401});expect(consume).toHaveBeenCalledTimes(1);
  });
  it('joined post-lock snapshot selects only the correct tenant route, costs and active versions',async()=>{
    async function fixture(name:string,cost:number,capacity:number){
      const t=await store.createTenant({name}),c=await store.createClient(t.id,{name:'client'}),k=await store.issueKey(t.id,c.id,{});
      const e=await store.createEndpoint(t.id,{method:'GET',path:'/products',baseUrl:'http://127.0.0.1:4101',cost});
      const a=await store.createPolicy(t.id,{...token,capacity,scope:'TENANT'});
      await store.createPolicy(t.id,{...token,capacity,scope:'CLIENT',targetId:c.id});
      await store.createPolicy(t.id,{...token,capacity,scope:'ENDPOINT',targetId:e.id});return {t,k,a};
    }
    const a=await fixture('sweep-a',2,15),b=await fixture('sweep-b',3,20);
    await store.updatePolicy(a.t.id,a.a.id,{...token,capacity:17,expectedVersion:1});
    const captured:{tenant:string;cost:number;capacity:number;version:number}[][]=[];
    const consume:import('../rate-limiter/hierarchical.js').QuotaEngine['consume']=async scopes=>{captured.push(scopes.map(s=>({tenant:s.identity.tenantId,cost:s.cost,capacity:s.policy.capacity,version:s.policy.version})));return {allowed:true,remainingRequests:1,retryAfterMs:0,evaluatedAtMs:100,approximate:false};};
    const stages:string[]=[];await store.admit(a.k.apiKey,'GET','/products',{consume},undefined,stage=>stages.push(stage));await store.admit(b.k.apiKey,'GET','/products',{consume});
    expect(captured[0]).toHaveLength(3);expect(captured[0]!.every(s=>s.tenant===a.t.id&&s.cost===2)).toBe(true);expect(captured[0]!.find(s=>s.version===2)?.capacity).toBe(17);
    expect(captured[1]).toHaveLength(3);expect(captured[1]!.every(s=>s.tenant===b.t.id&&s.cost===3&&s.capacity===20&&s.version===1)).toBe(true);
    expect(stages).toEqual(['dbPoolAcquire','dbTenantLock','dbSnapshotRead','dbBeforeQuota','quota']);
    await store.revokeKey(a.t.id,a.k.id);await expect(store.admit(a.k.apiKey,'GET','/products',{consume})).rejects.toMatchObject({status:401});expect(captured).toHaveLength(2);
  });
  it('authenticates real DB keys and requires all scopes (Redis transport mocked explicitly)',async()=>{
    const t=await store.createTenant({name:'m3-admission'});const c=await store.createClient(t.id,{name:'client'});const k=await store.issueKey(t.id,c.id,{});const e=await store.createEndpoint(t.id,{method:'GET',path:'/products',baseUrl:'http://127.0.0.1:4101'});
    const evalsha=vi.fn(async()=>[1,3,0,100,0,0,3]);const limiter=new HierarchicalLimiter({evalsha,eval:vi.fn(async()=>[])});
    await expect(store.admit(k.apiKey,'GET','/products',limiter)).rejects.toMatchObject({code:'POLICY_NOT_READY'});expect(evalsha).not.toHaveBeenCalled();
    await store.createPolicy(t.id,{...token,scope:'TENANT'});await store.createPolicy(t.id,{...token,scope:'CLIENT',targetId:c.id});await store.createPolicy(t.id,{...token,scope:'ENDPOINT',targetId:e.id});
    expect(await store.admit(k.apiKey,'GET','/products',limiter)).toMatchObject({decision:{allowed:true},origin:'http://127.0.0.1:4101'});expect(evalsha).toHaveBeenCalledTimes(1);
    await db.apiKey.update({where:{id:k.id},data:{expiresAt:new Date(Date.now()-1000)}});await expect(store.admit(k.apiKey,'GET','/products',limiter)).rejects.toMatchObject({status:401});expect(evalsha).toHaveBeenCalledTimes(1);
  });
  it('proxies to a real local HTTP upstream securely (Redis transport mocked explicitly)',async()=>{
    async function start(server:Server){server.listen(0,'127.0.0.1');await once(server,'listening');const addr=server.address();if(!addr||typeof addr==='string')throw new Error('No TCP port');return `http://127.0.0.1:${addr.port}`;}
    async function close(server:Server){await new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections();});}
    const upstream=createServer((req,res)=>{if(req.url==='/redirect'){res.writeHead(302,{Location:'http://169.254.169.254/'}).end();return;}res.writeHead(200,{'content-type':'application/json','set-cookie':'blocked=1'}).end(JSON.stringify({key:!!req.headers['x-api-key'],cookie:!!req.headers.cookie,auth:!!req.headers.authorization}));});
    const origin=await start(upstream);let gateway:Server|undefined;
    try {
      const local=new ControlStore(db,new Set([origin]));const t=await local.createTenant({name:'m3-http-test'});const c=await local.createClient(t.id,{name:'client'});const k=await local.issueKey(t.id,c.id,{});
      await local.createPolicy(t.id,{...token,scope:'TENANT'});await local.createPolicy(t.id,{...token,scope:'CLIENT',targetId:c.id});
      for(const path of ['/products','/redirect']){const e=await local.createEndpoint(t.id,{method:'GET',path,baseUrl:origin});await local.createPolicy(t.id,{...token,scope:'ENDPOINT',targetId:e.id});}
      let denied=false;const limiter=new HierarchicalLimiter({evalsha:vi.fn(async()=>denied?[0,0,1500,100,0,0,3]:[1,3,0,100,0,0,3]),eval:vi.fn(async()=>[])});
      gateway=createServer(createApp(async()=>({status:'ready',postgres:'up',redis:'up'}),{store:local,limiter,adminToken:'test-operator-secret-at-least-32-characters'}));const base=await start(gateway);
      const headers={'x-api-key':k.apiKey,authorization:'Bearer should-not-forward',cookie:'private=1'};
      const ok=await fetch(`${base}/api/products`,{headers});expect(ok.status).toBe(200);expect(await ok.json()).toEqual({key:false,cookie:false,auth:false});expect(ok.headers.get('set-cookie')).toBeNull();
      expect((await fetch(`${base}/api/redirect`,{headers})).status).toBe(502);expect((await fetch(`${base}/api/products?url=http://evil.test`,{headers})).status).toBe(400);expect((await fetch(`${base}/api/unknown`,{headers})).status).toBe(404);expect((await fetch(`${base}/admin/tenants`,{method:'POST'})).status).toBe(401);
      denied=true;const limited=await fetch(`${base}/api/products`,{headers});expect(limited.status).toBe(429);expect(limited.headers.get('retry-after')).toBe('2');
    } finally {if(gateway)await close(gateway);await close(upstream);}
  });
  it('persists dynamic failure/shadow modes and preserves omitted modes on subsequent update',async()=>{const t=await store.createTenant({name:'m4-policy'});const p=await store.createPolicy(t.id,{...token,scope:'TENANT',shadow:true,failureMode:'LOCAL'});await store.updatePolicy(t.id,p.id,{...token,expectedVersion:1,shadow:false,failureMode:'OPEN'});await store.updatePolicy(t.id,p.id,{...token,expectedVersion:2,capacity:8});const row=await db.policy.findUniqueOrThrow({where:{id:p.id},include:{active:true}});expect(row.active).toMatchObject({version:3,shadow:false,failureMode:'OPEN',capacity:8});});
  it('exercises real HTTP circuit recovery, shedding, metrics and outage policies (Redis transport mocked)',async()=>{
    async function start(server:Server){server.listen(0,'127.0.0.1');await once(server,'listening');const addr=server.address();if(!addr||typeof addr==='string')throw new Error('No TCP port');return `http://127.0.0.1:${addr.port}`;}
    async function close(server:Server){await new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections();});}
    let failing=true;let hits=0;let held:(()=>void)|undefined;let entered:(()=>void)|undefined;const waiting=new Promise<void>(r=>{entered=r;});
    const upstream=createServer((req,res)=>{hits++;if(req.url==='/slow'){entered?.();held=()=>res.writeHead(200,{'content-type':'application/json'}).end('{}');return;}res.writeHead(failing?500:200,{'content-type':'application/json'}).end('{}');});
    const origin=await start(upstream);let gateway:Server|undefined;
    try{const local=new ControlStore(db,new Set([origin]));const t=await local.createTenant({name:'m4-http'});const c=await local.createClient(t.id,{name:'client'});const k=await local.issueKey(t.id,c.id,{});await local.createPolicy(t.id,{...token,scope:'TENANT',failureMode:'OPEN'});await local.createPolicy(t.id,{...token,scope:'CLIENT',failureMode:'OPEN',targetId:c.id});
      const policies:string[]=[];for(const path of ['/products','/slow']){const e=await local.createEndpoint(t.id,{method:'GET',path,baseUrl:origin});const p=await local.createPolicy(t.id,{...token,scope:'ENDPOINT',failureMode:'OPEN',targetId:e.id});policies.push(p.id);}
      const metrics=new Observability(()=>undefined);let clock=0;const guard=new UpstreamGuard(new Set([origin]),metrics,2,1,1,100,()=>clock);let down=false;const limiter=new ResilientLimiter({consume:vi.fn(async()=>{if(down)throw new Error('Connection is closed.');return {allowed:true,remainingRequests:5,retryAfterMs:0,evaluatedAtMs:1,approximate:false,source:'redis' as const};})},new BoundedFallback(10,2,()=>clock),metrics);
      const adminToken='test-operator-secret-at-least-32-characters';gateway=createServer(createApp(async()=>({status:'ready',postgres:'up',redis:'up'}),{store:local,limiter,guard,metrics,limitState:()=>limiter.snapshot(),adminToken}));const base=await start(gateway);const headers={'x-api-key':k.apiKey};const call=(path:string)=>fetch(`${base}/api${path}`,{headers});
      expect((await call('/products')).status).toBe(500);expect((await call('/products')).status).toBe(503);expect(hits).toBe(1);clock=100;failing=false;expect((await call('/products')).status).toBe(200);
      const slow=call('/slow');await waiting;expect((await call('/products')).status).toBe(503);held!();held=undefined;expect((await slow).status).toBe(200);
      down=true;const opened=await call('/products');expect(opened.status).toBe(200);expect(opened.headers.get('x-ratelimit-source')).toBe('open');expect(opened.headers.get('x-ratelimit-remaining')).toBeNull();await local.updatePolicy(t.id,policies[0]!,{...token,expectedVersion:1,failureMode:'CLOSED'});expect((await call('/products')).status).toBe(503);down=false;expect((await call('/products')).status).toBe(200);
      expect((await fetch(`${base}/admin/metrics`)).status).toBe(401);const snapshot=await fetch(`${base}/admin/metrics`,{headers:{authorization:`Bearer ${adminToken}`}});expect(snapshot.status).toBe(200);const body=await snapshot.json();expect(body.counters).toMatchObject({redis_outages:1,redis_recoveries:1,quota_open:1,quota_closed:1,backpressure_rejected:1,circuit_rejected:1});expect(body.upstream.upstreams[0].state).toBe('CLOSED');expect(JSON.stringify(body)).not.toContain(k.apiKey);
    }finally{held?.();if(gateway)await close(gateway);await close(upstream);}
  });
  it('rejects nonallowlisted endpoint and cross-tenant route policy',async()=>{const a=await store.createTenant({name:'m3-route-a'});const b=await store.createTenant({name:'m3-route-b'});await expect(store.createEndpoint(a.id,{method:'GET',path:'/products',baseUrl:'http://169.254.169.254:80'})).rejects.toMatchObject({code:'UPSTREAM_NOT_ALLOWLISTED'});const e=await store.createEndpoint(a.id,{method:'GET',path:'/products',baseUrl:'http://127.0.0.1:4101'});await expect(store.createPolicy(b.id,{...token,scope:'ENDPOINT',targetId:e.id})).rejects.toMatchObject({status:404});});
});
