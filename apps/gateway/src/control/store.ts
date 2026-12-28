import {performance} from 'node:perf_hooks';
import type {TimingStage} from '../resilience/metrics.js';
import type { createDatabase, Prisma } from '@limitgate/database';
import type { QuotaEngine } from '../rate-limiter/hierarchical.js';
import { type Policy } from '../rate-limiter/types.js';
import { HttpError, allowedOrigin, createApiKey, digest, equalsDigest, keyPrefix, parsePolicy, record, routeMethod, routePath, text, uuid, whole } from './validation.js';
type Db=ReturnType<typeof createDatabase>; type Tx=Prisma.TransactionClient;
type PolicyRow={algorithm:string;version:number;capacity:number;refillMilliPerSecond:number|null;windowMs:number|null;shadow:boolean;failureMode:string};
type AdmissionRow={tenantId:string;digest:string;revokedAt:Date|null;expiresAt:Date|null;endpointId:string|null;cost:number|null;baseUrl:string|null;enabled:boolean|null;policyId:string|null;scope:string|null;algorithm:string|null;version:number|null;capacity:number|null;refillMilliPerSecond:number|null;windowMs:number|null;shadow:boolean|null;failureMode:string|null};
function fromRow(row: PolicyRow): Policy { return parsePolicy(record(row),row.version); }
function versionData(p: Policy) { return { version:p.version, algorithm:p.algorithm, capacity:p.capacity, shadow:p.shadow??false, failureMode:p.failureMode??'CLOSED', refillMilliPerSecond:p.algorithm==='TOKEN_BUCKET'?p.refillMilliPerSecond:null, windowMs:p.algorithm==='TOKEN_BUCKET'?null:p.windowMs }; }
async function tenantLock(tx: Tx, tenantId: string, exclusive: boolean) {
  const rows=exclusive ? await tx.$queryRaw<{id:string}[]>`SELECT id FROM "Tenant" WHERE id=${tenantId}::uuid FOR UPDATE` : await tx.$queryRaw<{id:string}[]>`SELECT id FROM "Tenant" WHERE id=${tenantId}::uuid FOR SHARE`;
  if(!rows.length) throw new HttpError(404,'TENANT_NOT_FOUND');
}
async function audit(tx:Tx,tenantId:string,action:string,targetId:string,details:Prisma.InputJsonValue) { await tx.auditEvent.create({data:{tenantId,actorId:'operator',action,targetId,details}}); }
const keySelect={id:true,tenantId:true,clientId:true,prefix:true,createdAt:true,expiresAt:true,revokedAt:true} as const;
function expires(body:Record<string,unknown>):Date|null { return body.expiresInSeconds===undefined?null:new Date(Date.now()+whole(body.expiresInSeconds,1,31_536_000)*1000); }
export class ControlStore {
  constructor(private readonly db: Db, private readonly origins: ReadonlySet<string>) {}
  private write<T>(tenantId:string,fn:(tx:Tx)=>Promise<T>) { return this.db.$transaction(async tx=>{await tenantLock(tx,tenantId,true);return fn(tx);},{timeout:10_000,isolationLevel:'ReadCommitted'}); }
  async listTenants() { return this.db.tenant.findMany({take:100,orderBy:[{createdAt:'desc'},{id:'desc'}],select:{id:true,name:true,createdAt:true,_count:{select:{clients:true,endpoints:true,policies:true}}}}); }
  async tenantOverview(tenantId:string) {
    const row=await this.db.tenant.findUnique({where:{id:tenantId},select:{id:true,name:true,createdAt:true,clients:{take:100,orderBy:{createdAt:'desc'},select:{id:true,name:true,createdAt:true}},endpoints:{take:100,orderBy:{path:'asc'},select:{id:true,method:true,path:true,cost:true,upstream:{select:{baseUrl:true,enabled:true}}}},policies:{take:100,orderBy:{createdAt:'desc'},select:{id:true,scope:true,clientId:true,endpointId:true,activeVersion:true,active:true}},_count:{select:{clients:true,endpoints:true,policies:true}}}});
    if(!row)throw new HttpError(404,'TENANT_NOT_FOUND');return row;
  }
  async listAudit(tenantId:string) {
    return this.db.auditEvent.findMany({where:{tenantId},take:100,orderBy:[{createdAt:'desc'},{id:'desc'}],select:{id:true,actorId:true,action:true,targetId:true,details:true,createdAt:true}});
  }
  async createTenant(input:unknown) { const name=text(record(input).name); return this.db.$transaction(async tx=>{const t=await tx.tenant.create({data:{name}});await audit(tx,t.id,'TENANT_CREATED',t.id,{});return t;}); }
  async createClient(tenantId:string,input:unknown) { const name=text(record(input).name); return this.write(tenantId,async tx=>{const c=await tx.client.create({data:{tenantId,name}});await audit(tx,tenantId,'CLIENT_CREATED',c.id,{});return c;}); }
  async createEndpoint(tenantId:string,input:unknown) {
    const body=record(input); const method=routeMethod(body.method); const path=routePath(body.path); const baseUrl=allowedOrigin(body.baseUrl,this.origins); const cost=whole(body.cost??1,1,1_000_000);
    return this.write(tenantId,async tx=>{const upstream=await tx.upstream.upsert({where:{baseUrl},create:{name:`origin:${baseUrl}`,baseUrl,enabled:true},update:{}});if(!upstream.enabled)throw new HttpError(409,'UPSTREAM_DISABLED');const e=await tx.endpoint.create({data:{tenantId,method,path,cost,upstreamId:upstream.id}});await audit(tx,tenantId,'ENDPOINT_CREATED',e.id,{method,path,upstreamId:upstream.id,cost});return e;});
  }
  async issueKey(tenantId:string,clientId:string,input:unknown) { const expiration=expires(record(input)); return this.write(tenantId,async tx=>{
    if(!await tx.client.findUnique({where:{tenantId_id:{tenantId,id:clientId}}}))throw new HttpError(404,'CLIENT_NOT_FOUND');
    const key=createApiKey();const row=await tx.apiKey.create({data:{tenantId,clientId,prefix:key.prefix,digest:key.digest,expiresAt:expiration},select:keySelect});await audit(tx,tenantId,'KEY_ISSUED',row.id,{clientId,prefix:row.prefix});return {...row,apiKey:key.token};}); }
  async listKeys(tenantId:string,clientId:string) { return this.db.apiKey.findMany({where:{tenantId,clientId},take:100,select:keySelect,orderBy:{createdAt:'desc'}}); }
  async revokeKey(tenantId:string,keyId:string) { return this.write(tenantId,async tx=>{const row=await tx.apiKey.findFirst({where:{id:keyId,tenantId}});if(!row)throw new HttpError(404,'KEY_NOT_FOUND');if(row.revokedAt)return {id:keyId,revokedAt:row.revokedAt};const updated=await tx.apiKey.update({where:{id:keyId},data:{revokedAt:new Date()},select:keySelect});await audit(tx,tenantId,'KEY_REVOKED',keyId,{clientId:row.clientId});return updated;}); }
  async rotateKey(tenantId:string,keyId:string,input:unknown) { const expiration=expires(record(input));return this.write(tenantId,async tx=>{const old=await tx.apiKey.findFirst({where:{id:keyId,tenantId}});if(!old||old.revokedAt)throw new HttpError(404,'ACTIVE_KEY_NOT_FOUND');await tx.apiKey.update({where:{id:keyId},data:{revokedAt:new Date()}});const key=createApiKey();const row=await tx.apiKey.create({data:{tenantId,clientId:old.clientId,prefix:key.prefix,digest:key.digest,expiresAt:expiration},select:keySelect});await audit(tx,tenantId,'KEY_ROTATED',keyId,{replacementId:row.id,clientId:old.clientId});return {...row,apiKey:key.token};}); }
  async createPolicy(tenantId:string,input:unknown) { const body=record(input);const scope=body.scope;if(scope!=='TENANT'&&scope!=='CLIENT'&&scope!=='ENDPOINT')throw new HttpError(400,'INVALID_SCOPE');const target=scope==='TENANT'?null:uuid(body.targetId);const p=parsePolicy(body,1);return this.write(tenantId,async tx=>{
    if(scope==='CLIENT'&&!await tx.client.findFirst({where:{id:target!,tenantId}}))throw new HttpError(404,'CLIENT_NOT_FOUND');
    if(scope==='ENDPOINT'&&!await tx.endpoint.findFirst({where:{id:target!,tenantId}}))throw new HttpError(404,'ENDPOINT_NOT_FOUND');
    const policy=await tx.policy.create({data:{tenantId,scope,clientId:scope==='CLIENT'?target:null,endpointId:scope==='ENDPOINT'?target:null}});
    await tx.policyVersion.create({data:{policyId:policy.id,...versionData(p)}});await tx.policy.update({where:{id:policy.id},data:{activeVersion:1}});await audit(tx,tenantId,'POLICY_CREATED',policy.id,{scope,version:1,shadow:p.shadow??false,failureMode:p.failureMode??'CLOSED'});return {id:policy.id,scope,activeVersion:1};}); }
  async updatePolicy(tenantId:string,policyId:string,input:unknown) { const body=record(input);const expected=whole(body.expectedVersion,1,2147483646);return this.write(tenantId,async tx=>{const row=await tx.policy.findFirst({where:{id:policyId,tenantId},include:{active:true}});if(!row?.active)throw new HttpError(404,'POLICY_NOT_FOUND');if(row.activeVersion!==expected)throw new HttpError(409,'VERSION_CONFLICT');
    const old=fromRow(row.active);const p=parsePolicy({...body,shadow:body.shadow===undefined?row.active.shadow:body.shadow,failureMode:body.failureMode===undefined?row.active.failureMode:body.failureMode},expected+1);if(old.algorithm!==p.algorithm || (old.algorithm!=='TOKEN_BUCKET'&&p.algorithm!=='TOKEN_BUCKET'&&old.windowMs!==p.windowMs))throw new HttpError(409,'INCOMPATIBLE_POLICY_UPDATE');
    await tx.policyVersion.create({data:{policyId,...versionData(p)}});await tx.policy.update({where:{id:policyId},data:{activeVersion:p.version}});await audit(tx,tenantId,'POLICY_UPDATED',policyId,{from:expected,to:p.version,shadow:p.shadow??false,failureMode:p.failureMode??'CLOSED'});return {id:policyId,activeVersion:p.version};}); }
  async admit(key:string,method:string,path:string,limiter:QuotaEngine,requestId?:string,timing?:(stage:TimingStage,ms:number)=>void) {
    const prefix=keyPrefix(key);const hashed=digest(key);const start=performance.now();
    return this.db.$transaction(async tx=>{
      // Resolve the candidate and lock its tenant in one round trip. All admin
      // mutations still use FOR UPDATE; credentials and configuration are re-read
      // after this lock in a fresh READ COMMITTED statement.
      const transactionEntered=performance.now();timing?.('dbPoolAcquire',transactionEntered-start);
      const [candidate]=await tx.$queryRaw<{tenantId:string}[]>`SELECT t.id AS "tenantId" FROM "ApiKey" k JOIN "Tenant" t ON t.id=k."tenantId" WHERE k.prefix=${prefix} FOR SHARE OF t`;
      const lockedAt=performance.now();timing?.('dbTenantLock',lockedAt-transactionEntered);
      if(!candidate)throw new HttpError(401,'INVALID_API_KEY');
      // One fresh post-lock snapshot replaces three separate reads. LEFT JOINs
      // preserve distinct unauthorized, unknown route, and missing policy outcomes.
      // Both endpoint and policy join predicates are scoped to the authenticated tenant.
      const rows=await tx.$queryRaw<AdmissionRow[]>`SELECT k."tenantId",k.digest,k."revokedAt",k."expiresAt",
        e.id AS "endpointId",e.cost,u."baseUrl",u.enabled,
        p.id AS "policyId",p.scope::text AS scope,v.algorithm::text AS algorithm,v.version,v.capacity,
        v."refillMilliPerSecond",v."windowMs",v.shadow,v."failureMode"::text AS "failureMode"
        FROM "ApiKey" k
        LEFT JOIN "Endpoint" e ON e."tenantId"=k."tenantId" AND e.method=${method} AND e.path=${path}
        LEFT JOIN "Upstream" u ON u.id=e."upstreamId"
        LEFT JOIN "Policy" p ON p."tenantId"=k."tenantId" AND
          (p.scope='TENANT' OR (p.scope='CLIENT' AND p."clientId"=k."clientId") OR (p.scope='ENDPOINT' AND p."endpointId"=e.id))
        LEFT JOIN "PolicyVersion" v ON v."policyId"=p.id AND v.version=p."activeVersion"
        WHERE k.prefix=${prefix} AND k."tenantId"=${candidate.tenantId}::uuid`;
      timing?.('dbSnapshotRead',performance.now()-lockedAt);
      const auth=rows[0];
      if(!auth||auth.tenantId!==candidate.tenantId||!equalsDigest(auth.digest,hashed)||auth.revokedAt||(auth.expiresAt&&auth.expiresAt<=new Date()))throw new HttpError(401,'INVALID_API_KEY');
      if(!auth.endpointId||auth.cost===null||!auth.baseUrl||!auth.enabled)throw new HttpError(404,'ROUTE_NOT_FOUND');
      const origin=allowedOrigin(auth.baseUrl,this.origins);
      if(rows.length!==3||new Set(rows.map(r=>r.scope)).size!==3)throw new HttpError(503,'POLICY_NOT_READY');
      const scopes=rows.map(row=>{
        if(!row.policyId||!row.algorithm||row.version===null||row.capacity===null||row.shadow===null||!row.failureMode)throw new HttpError(503,'POLICY_NOT_READY');
        const policy=fromRow({...row,algorithm:row.algorithm,version:row.version,capacity:row.capacity,shadow:row.shadow,failureMode:row.failureMode});
        const cost=policy.algorithm==='SLIDING_LOG'?1:auth.cost!;if(cost>policy.capacity)throw new HttpError(503,'POLICY_COST_EXCEEDS_CAPACITY');
        return {identity:{tenantId:auth.tenantId,policyId:row.policyId},policy,cost};
      });
      const quotaStart=performance.now();timing?.('dbBeforeQuota',quotaStart-start);
      try{const decision=await limiter.consume(scopes,requestId);return {decision,origin,path};}finally{timing?.('quota',performance.now()-quotaStart);}
    },{timeout:10_000,isolationLevel:'ReadCommitted'});
  }
}
