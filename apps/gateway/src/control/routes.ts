import { performance } from 'node:perf_hooks';
import express, { type Request, type Response, type NextFunction } from 'express';
import { type ControlStore } from './store.js';
import { type QuotaEngine } from '../rate-limiter/hierarchical.js';
import { HttpError, digest, equalsDigest, keyPrefix, routeMethod, routePath, uuid } from './validation.js';
import { proxyRequest } from './proxy.js';
import type { Observability } from '../resilience/metrics.js';
import type { UpstreamGuard } from '../resilience/upstream.js';
export interface GatewayControl { store:ControlStore; limiter:QuotaEngine; adminToken?:string; metrics?:Observability; guard?:UpstreamGuard; limitState?:()=>unknown }
export function adminRouter(control:GatewayControl) {
  const router=express.Router();
  const hash=control.adminToken?digest(control.adminToken):null;
  router.use((req,res,next)=>{res.set('Cache-Control','no-store');const auth=req.get('authorization');if(!hash||!auth?.startsWith('Bearer ')||!equalsDigest(digest(auth.slice(7)),hash))return next(new HttpError(401,'ADMIN_UNAUTHORIZED'));next();});
  router.use(express.json({limit:'32kb',strict:true}));
  const store=control.store;
  router.get('/metrics',(_req,res)=>{if(!control.metrics)throw new HttpError(503,'METRICS_UNAVAILABLE');res.json({...control.metrics.snapshot(),resilience:control.limitState?.(),upstream:control.guard?.snapshot()});});
  router.get('/tenants',async(_req,res)=>{res.json(await store.listTenants());});
  router.get('/tenants/:tenantId',async(req,res)=>{res.json(await store.tenantOverview(uuid(req.params.tenantId)));});
  router.get('/tenants/:tenantId/audit',async(req,res)=>{res.json(await store.listAudit(uuid(req.params.tenantId)));});
  router.post('/tenants',async(req,res)=>{res.status(201).json(await store.createTenant(req.body));});
  router.post('/tenants/:tenantId/clients',async(req,res)=>{res.status(201).json(await store.createClient(uuid(req.params.tenantId),req.body));});
  router.post('/tenants/:tenantId/endpoints',async(req,res)=>{res.status(201).json(await store.createEndpoint(uuid(req.params.tenantId),req.body));});
  router.post('/tenants/:tenantId/clients/:clientId/keys',async(req,res)=>{res.status(201).json(await store.issueKey(uuid(req.params.tenantId),uuid(req.params.clientId),req.body??{}));});
  router.get('/tenants/:tenantId/clients/:clientId/keys',async(req,res)=>{res.json(await store.listKeys(uuid(req.params.tenantId),uuid(req.params.clientId)));});
  router.post('/tenants/:tenantId/keys/:keyId/rotate',async(req,res)=>{res.status(201).json(await store.rotateKey(uuid(req.params.tenantId),uuid(req.params.keyId),req.body??{}));});
  router.delete('/tenants/:tenantId/keys/:keyId',async(req,res)=>{res.json(await store.revokeKey(uuid(req.params.tenantId),uuid(req.params.keyId)));});
  router.post('/tenants/:tenantId/policies',async(req,res)=>{res.status(201).json(await store.createPolicy(uuid(req.params.tenantId),req.body));});
  router.put('/tenants/:tenantId/policies/:policyId',async(req,res)=>{res.json(await store.updatePolicy(uuid(req.params.tenantId),uuid(req.params.policyId),req.body));});
  return router;
}
export function proxyRouter(control:GatewayControl) {
  const router=express.Router();
  router.use((req,res,next)=>{res.set('Cache-Control','no-store');try{keyPrefix(req.get('x-api-key'));routeMethod(req.method);routePath(req.path);if(req.url!==req.path)throw new HttpError(400,'QUERY_NOT_ALLOWED');next();}catch(e){next(e);}});
  router.use(express.raw({type:()=>true,limit:'64kb',inflate:false}));
  router.use(async(req,res)=>{
    // Reject malformed bodies before charging quota.
    if(Buffer.isBuffer(req.body)&&req.body.length){if(req.method==='GET'||req.method==='HEAD')throw new HttpError(400,'BODY_NOT_ALLOWED');if(req.headers['content-type']?.split(';')[0]!=='application/json')throw new HttpError(415,'UNSUPPORTED_CONTENT_TYPE');try{JSON.parse(req.body.toString('utf8'));}catch{throw new HttpError(400,'INVALID_JSON');}}
    const release=control.guard?.enterGlobal();
    try {
      const admissionStart=performance.now();
      const result=await control.store.admit(req.get('x-api-key')!,req.method,req.path,control.limiter,res.get('X-Request-Id'),control.metrics?((stage,ms)=>control.metrics!.timing(stage,ms)):undefined).finally(()=>control.metrics?.timing('admission',performance.now()-admissionStart));
      const d=result.decision; if(d.remainingRequests!==null){res.set('X-RateLimit-Remaining',String(d.remainingRequests));res.set('X-RateLimit-Accuracy',d.approximate?'approximate':'exact');}res.set('X-RateLimit-Source',d.source??'redis');
      if(!d.allowed){const seconds=Math.max(1,Math.ceil(d.retryAfterMs/1000));res.set('Retry-After',String(seconds));res.status(429).json({error:'RATE_LIMIT_EXCEEDED',retryAfterSeconds:seconds,remaining:d.remainingRequests});return;}
      if(res.destroyed)return;
      const finish=control.guard?.enterOrigin(result.origin);
      const proxyStart=performance.now();try{await proxyRequest(req,res,result.origin,result.path);finish?.(res.statusCode<500);}catch(e){finish?.(false);throw e;}finally{control.metrics?.timing('proxy',performance.now()-proxyStart);}
    } finally {release?.();}
  });
  return router;
}
export function gatewayError(error:unknown,_req:Request,res:Response,next:NextFunction) {
  if(res.headersSent){next(error);return;}
  const e=error as {code?:unknown;status?:unknown};
  const status=error instanceof HttpError?error.status:e?.code==='P2002'?409:e?.status===413?413:e?.status===415?415:e?.status===400?400:503;
  const code=error instanceof HttpError?error.code:status===409?'CONFLICT':status===413?'BODY_TOO_LARGE':status===415?'UNSUPPORTED_CONTENT_TYPE':status===400?'INVALID_BODY':'GATEWAY_UNAVAILABLE';
  res.set('Cache-Control','no-store').status(status).json({error:code});
}
