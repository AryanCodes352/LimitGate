import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, connect, type Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { redisClientOptions } from '../resilience/redis-options.js';
import { config } from 'dotenv';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HierarchicalLimiter, type ScopedQuota } from './hierarchical.js';
import { quotaKeys } from './types.js';
import { BoundedFallback, ResilientLimiter } from '../resilience/fallback.js';
import { Observability } from '../resilience/metrics.js';
config({quiet:true});const url=new URL(process.env.REDIS_URL??'redis://127.0.0.1:56379');if(url.protocol!=='redis:'||!['localhost','127.0.0.1'].includes(url.hostname)||url.port!=='56379')throw new Error('Dedicated local Redis required');
const options={lazyConnect:true,enableOfflineQueue:false,autoResendUnfulfilledCommands:false,retryStrategy:()=>null,connectTimeout:1500,commandTimeout:5000,maxRetriesPerRequest:0};
const r=new Redis(url.toString(),options),r2=new Redis(url.toString(),options);r.on('error',()=>undefined);r2.on('error',()=>undefined);
const a=new HierarchicalLimiter(r),b=new HierarchicalLimiter(r2);const all:ScopedQuota[][]=[];
function fresh():ScopedQuota[]{const tenantId=`test-${randomUUID()}`;const ids=['tenant','client','endpoint'].map(policyId=>({tenantId,policyId}));const scopes:ScopedQuota[]=[{identity:ids[0]!,policy:{algorithm:'TOKEN_BUCKET',version:1,capacity:10,refillMilliPerSecond:1},cost:2},{identity:ids[1]!,policy:{algorithm:'SLIDING_COUNTER',version:1,capacity:10,windowMs:86_400_000},cost:2},{identity:ids[2]!,policy:{algorithm:'SLIDING_LOG',version:1,capacity:1,windowMs:60_000},cost:1}];all.push(scopes);return scopes;}
beforeAll(async()=>{await Promise.all([r.connect(),r2.connect()]);expect(await r.ping()).toBe('PONG');});afterAll(async()=>{try{if(r.status==='ready')for(const scopes of all)for(const s of scopes)await r.del(...quotaKeys(s.identity),...quotaKeys(s.identity,true));}finally{r.disconnect();r2.disconnect();}});
describe('real mixed-algorithm hierarchical quotas',()=>{
  it('admits one across concurrent independent Redis clients and does not partially deduct other scopes',async()=>{const scopes=fresh();const results=await Promise.all(Array.from({length:30},(_,i)=>(i%2?a:b).consume(scopes)));expect(results.filter(x=>x.allowed)).toHaveLength(1);expect(results.every(x=>x.approximate)).toBe(true);expect(Math.floor(Number(await r.hget(quotaKeys(scopes[0]!.identity)[0],'tokens'))/1_000_000)).toBe(8);expect(Number(await r.hget(quotaKeys(scopes[1]!.identity)[0],'current'))).toBe(2);expect(await r.zcard(quotaKeys(scopes[2]!.identity)[1])).toBe(1);});
  it('preserves log history on capacity changes, rejects stale versions before touching any scope',async()=>{const scopes=fresh();await a.consume(scopes);const last=scopes[2]!;const updated:ScopedQuota={...last,policy:{...last.policy,version:2,capacity:2}};expect((await b.consume([scopes[0]!,scopes[1]!,updated])).allowed).toBe(true);expect(await r.zcard(quotaKeys(last.identity)[1])).toBe(2);const snapshot=await r.hgetall(quotaKeys(scopes[0]!.identity)[0]);await expect(a.consume(scopes)).rejects.toThrow('LIMITGATE_POLICY_MISMATCH');expect(await r.hgetall(quotaKeys(scopes[0]!.identity)[0])).toEqual(snapshot);const lower:ScopedQuota={...updated,policy:{...updated.policy,version:3,capacity:1}};expect((await a.consume([scopes[0]!,scopes[1]!,lower])).allowed).toBe(false);expect(await r.zcard(quotaKeys(last.identity)[1])).toBe(2);});
  it('isolates shadow state, never blocks on shadow denial, promotes without resetting active quota',async()=>{const scopes=fresh();const last=scopes[2]!;const shadow:ScopedQuota={...last,policy:{...last.policy,shadow:true}};const input=[scopes[0]!,scopes[1]!,shadow];expect(await a.consume(input)).toMatchObject({allowed:true,shadowDenied:0});expect(await b.consume(input)).toMatchObject({allowed:true,shadowDenied:1});expect(await r.zcard(quotaKeys(last.identity,true)[1])).toBe(1);expect(await r.exists(...quotaKeys(last.identity))).toBe(0);const enforce:ScopedQuota={...last,policy:{...last.policy,version:2,shadow:false}};const before=Math.floor(Number(await r.hget(quotaKeys(scopes[0]!.identity)[0],'tokens'))/1_000_000);expect((await a.consume([scopes[0]!,scopes[1]!,enforce])).allowed).toBe(false);expect(await r.zcard(quotaKeys(last.identity)[1])).toBe(1);expect(await r.exists(...quotaKeys(last.identity,true))).toBe(0);expect(Math.floor(Number(await r.hget(quotaKeys(scopes[0]!.identity)[0],'tokens'))/1_000_000)).toBe(before);});
  it('recovers from an actual Redis client disconnect without replaying local charges',async()=>{const client=new Redis(url.toString(),options);client.on('error',()=>undefined);const metrics=new Observability(()=>undefined);const limiter=new ResilientLimiter(new HierarchicalLimiter(client),new BoundedFallback(10,3),metrics);const scopes=fresh().map(s=>({...s,policy:{...s.policy,failureMode:'LOCAL' as const}}));try{await client.connect();expect((await limiter.consume(scopes)).source).toBe('redis');client.disconnect();if(client.status!=='end')await once(client,'end');expect((await limiter.consume(scopes)).source).toBe('local');await client.connect();expect((await limiter.consume(scopes)).source).toBe('redis');expect(metrics.snapshot().counters).toMatchObject({redis_outages:1,redis_recoveries:1});}finally{client.disconnect();}});
});

describe('real Redis TCP outage and automatic reconnect',()=>{
  it('recovers automatically after network restoration, without replaying fallback charges',async()=>{
    // A private ephemeral loopback relay interrupts only this test client; the actual
    // Redis server and all other clients remain untouched.
    let available=true;
    const sockets=new Set<Socket>();
    const relay=createServer(inbound=>{
      if(!available){inbound.destroy();return;}
      const outbound=connect({host:url.hostname,port:Number(url.port)});
      sockets.add(inbound);sockets.add(outbound);
      inbound.on('error',()=>outbound.destroy());outbound.on('error',()=>inbound.destroy());
      inbound.once('close',()=>{sockets.delete(inbound);outbound.destroy();});
      outbound.once('close',()=>{sockets.delete(outbound);inbound.destroy();});
      inbound.pipe(outbound);outbound.pipe(inbound);
    });
    relay.listen(0,'127.0.0.1');await once(relay,'listening');
    const address=relay.address();if(!address||typeof address==='string')throw new Error('Expected relay TCP address');
    const relayUrl=new URL(url);relayUrl.hostname='127.0.0.1';relayUrl.port=String(address.port);
    const client=new Redis(relayUrl.toString(),redisClientOptions);client.on('error',()=>undefined);
    const metrics=new Observability(()=>undefined);
    const limiter=new ResilientLimiter(new HierarchicalLimiter(client),new BoundedFallback(10,3),metrics);
    const scopes=fresh().map(s=>({...s,policy:{...s.policy,failureMode:'LOCAL' as const}}));
    const endpointKey=quotaKeys(scopes[2]!.identity)[1];
    async function waitFor(predicate:()=>boolean){const end=Date.now()+8000;while(!predicate()){if(Date.now()>=end)throw new Error('Timed out waiting for Redis transport state');await delay(20);}}
    try{
      await client.connect();expect(await limiter.consume(scopes)).toMatchObject({allowed:true,source:'redis'});
      expect(await r.zcard(endpointKey)).toBe(1);
      available=false;for(const socket of sockets)socket.destroy();
      await waitFor(()=>client.status!=='ready');
      expect(await limiter.consume(scopes)).toMatchObject({allowed:true,source:'local'});
      expect(await limiter.consume(scopes)).toMatchObject({allowed:false,source:'local'});
      expect(await r.zcard(endpointKey)).toBe(1);
      available=true;
      // No client.connect() or manual retry after the disruption.
      await waitFor(()=>client.status==='ready');
      expect(await limiter.consume(scopes)).toMatchObject({allowed:false,source:'redis'});
      expect(await r.zcard(endpointKey)).toBe(1);
      expect(metrics.snapshot().counters).toMatchObject({redis_outages:1,redis_recoveries:1,quota_local:2});
    }finally{client.disconnect();for(const socket of sockets)socket.destroy();await new Promise<void>(resolve=>relay.close(()=>resolve()));}
  },20000);
});
