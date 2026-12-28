import {describe,it,expect,vi} from 'vitest';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createApp} from '../app.js';
import type {ControlStore} from './store.js';
describe('HTTP security boundary',()=>{
  it('requires bearer auth for listing, rejects malformed and query paths, never exposes store on unauthorized requests',async()=>{
    const listTenants=vi.fn(async()=>[]),admit=vi.fn();
    const store={listTenants,admit} as unknown as ControlStore;
    const server=createServer(createApp(async()=>({status:'ready',postgres:'up',redis:'up'}),{store,limiter:{consume:vi.fn()},adminToken:'a'.repeat(32)}));
    server.listen(0,'127.0.0.1');await once(server,'listening');const addr=server.address();if(!addr||typeof addr==='string')throw new Error('TCP required');const base='http://127.0.0.1:'+addr.port;
    try{
      for(const path of ['/admin/tenants','/admin/tenants/00000000-0000-0000-0000-000000000001','/admin/tenants/00000000-0000-0000-0000-000000000001/audit','/admin/metrics']){
        const r=await fetch(base+path);expect(r.status).toBe(401);expect(r.headers.get('cache-control')).toBe('no-store');expect(r.headers.get('access-control-allow-origin')).toBeNull();expect(r.headers.get('x-content-type-options')).toBe('nosniff');expect(r.headers.get('content-security-policy')).toContain("default-src 'none'");expect(r.headers.get('x-powered-by')).toBeNull();
      }
      expect(listTenants).not.toHaveBeenCalled();
      expect((await fetch(base+'/admin/tenants',{headers:{authorization:'Bearer '+ 'a'.repeat(32)}})).status).toBe(200);expect(listTenants).toHaveBeenCalledTimes(1);
      expect((await fetch(base+'/api/products')).status).toBe(401);
      const key='lgk_'+'a'.repeat(24)+'.'+'b'.repeat(43);
      for(const path of ['/api/products?url=https://external.invalid','/api/%2f%2fexternal.invalid'])expect((await fetch(base+path,{headers:{'x-api-key':key}})).status).toBe(400);
      expect((await fetch(base+'/api/products',{method:'POST',headers:{'x-api-key':key,'content-type':'application/json'},body:'x'.repeat(70000)})).status).toBe(413);
      expect(admit).not.toHaveBeenCalled();
    }finally{await new Promise<void>(r=>{server.close(()=>r());server.closeAllConnections();});}
  });
});
