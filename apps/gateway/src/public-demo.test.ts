import { describe,it,expect } from 'vitest';
import { DemoAdmission,cachedReadiness,dashboardCsp } from './public-demo.js';
import { createApp } from './app.js';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { mkdtemp,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { GatewayControl } from './control/routes.js';
import type { Readiness } from '@limitgate/shared';

describe('bounded public demo deployment',()=>{
 it('does not trust caller IP, uses fixed token bound and refills',()=>{
  let now=0;const limit=new DemoAdmission(2,3,()=>now);expect([limit.allow(),limit.allow(),limit.allow(),limit.allow()]).toEqual([true,true,true,false]);now=500;expect(limit.allow()).toBe(true);expect(limit.allow()).toBe(false);now=1e9;expect([limit.allow(),limit.allow(),limit.allow(),limit.allow()]).toEqual([true,true,true,false]);
 });
 it('coalesces probes and caches unavailable dependencies rather than inventing readiness',async()=>{
  let count=0,clock=0;const status:Readiness={status:'not_ready',postgres:'up',redis:'down'};
  const get=cachedReadiness(async()=>{count++;return status;},1000,()=>clock);
  expect(await Promise.all([get(),get(),get()])).toEqual([status,status,status]);expect(count).toBe(1);clock=999;await get();expect(count).toBe(1);clock=1000;await get();expect(count).toBe(2);
 });
 it('serves same-origin static dashboard while denying unauthenticated admin/proxy and shedding excess demo traffic',async()=>{
  const dir=await mkdtemp(resolve(tmpdir(),'limitgate-public-'));
  await writeFile(resolve(dir,'index.html'),'<!doctype html><title>LimitGate test</title>');
  const control={store:{},limiter:{},adminToken:'a'.repeat(64)} as unknown as GatewayControl;
  const server=createApp(async()=>({status:'ready',postgres:'up',redis:'up'}),control,{dashboardDir:dir,redisMode:'embedded'}).listen(0,'127.0.0.1');
  try{
   await once(server,'listening');const a=server.address();if(!a||typeof a==='string')throw new Error('No port');const base='http://127.0.0.1:'+a.port;
   const readiness=await fetch(base+'/health/ready');expect(await readiness.json()).toEqual({status:'ready',postgres:'up',redis:'up',instanceMode:'hosted-embedded'});
   const root=await fetch(base);expect(root.status).toBe(200);expect(root.headers.get('content-security-policy')).toBe(dashboardCsp);expect(await root.text()).toContain('LimitGate test');
   const admin=await fetch(base+'/admin/metrics');expect(admin.status).toBe(401);expect(admin.headers.get('content-security-policy')).toContain("default-src 'none'");await admin.arrayBuffer();
   const api=await fetch(base+'/api/products');expect(api.status).toBe(401);await api.arrayBuffer();
   const batch=await Promise.all(Array.from({length:20},(_,i)=>fetch(base+'/admin/metrics',{headers:{'x-forwarded-for':'192.0.2.'+i}})));
   expect(batch.some(r=>r.status===429)).toBe(true);expect(batch.every(r=>r.status===401||r.status===429)).toBe(true);await Promise.all(batch.map(r=>r.arrayBuffer()));
   expect((await fetch(base+'/health/live')).status).toBe(200);expect((await fetch(base+'/proxy?url=http://example.test')).status).toBe(404);
  }finally{await new Promise<void>(r=>{server.close(()=>r());server.closeAllConnections();});await rm(dir,{recursive:true,force:true});}
 });
});
