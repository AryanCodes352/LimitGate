import { performance } from 'node:perf_hooks';
import { HttpError } from '../control/validation.js';
import { quotaKeys, validatePolicy } from '../rate-limiter/types.js';
import type { HierarchicalDecision, QuotaEngine, ScopedQuota } from '../rate-limiter/hierarchical.js';
import type { Observability } from './metrics.js';
const SCALE=1_000_000;
type State={version:number;algorithm:string;capacity:number;parameter:number;last:number;tokens:number;events:{at:number;cost:number}[]};
export class BoundedFallback {
  private readonly states=new Map<string,State>();
  constructor(private readonly maxEntries=1024,private readonly maxBurst=10,private readonly clock:()=>number=()=>performance.now()) {if(!Number.isSafeInteger(maxEntries)||maxEntries<1||maxEntries>10_000||!Number.isSafeInteger(maxBurst)||maxBurst<1||maxBurst>100)throw new RangeError('Invalid fallback bounds');}
  get size(){return this.states.size;}
  private expired(s:State,now:number){return s.algorithm==='TOKEN_BUCKET'?now-s.last>=Math.ceil((s.capacity*SCALE-s.tokens)/s.parameter):s.events.every(e=>e.at<=now-s.parameter);}
  consume(scopes:readonly ScopedQuota[]):HierarchicalDecision {
    if(scopes.length!==3||new Set(scopes.map(s=>s.identity.tenantId)).size!==1||new Set(scopes.map(s=>s.identity.policyId)).size!==3)throw new RangeError('Invalid local hierarchy');
    const now=Math.floor(this.clock());const local=scopes.filter(s=>!s.policy.shadow&&s.policy.failureMode==='LOCAL');
    // Never evict a live debt just to make room for a new key.
    for(const [key,state] of this.states)if(this.expired(state,now))this.states.delete(key);
    const keys=local.map(s=>quotaKeys(s.identity)[0]);if(this.states.size+keys.filter(k=>!this.states.has(k)).length>this.maxEntries)throw new HttpError(503,'LOCAL_FALLBACK_FULL');
    const previews=local.map((scope,i)=>{const {policy,cost}=scope;validatePolicy(policy,cost);const key=keys[i]!;const cap=Math.min(policy.capacity,this.maxBurst);if(cost>cap)throw new HttpError(503,'LOCAL_FALLBACK_COST');const parameter=policy.algorithm==='TOKEN_BUCKET'?policy.refillMilliPerSecond:policy.windowMs;const old=this.states.get(key);
      if(old&&(old.version>policy.version||old.algorithm!==policy.algorithm||(policy.algorithm!=='TOKEN_BUCKET'&&old.parameter!==parameter)||(old.version===policy.version&&(old.capacity!==cap||old.parameter!==parameter))))throw new HttpError(503,'LOCAL_POLICY_MISMATCH');
      const time=Math.max(now,old?.last??now);const state:State={version:policy.version,algorithm:policy.algorithm,capacity:cap,parameter,last:time,tokens:cap*SCALE,events:[]};let remaining:number,retry=0;
      if(policy.algorithm==='TOKEN_BUCKET'){
        if(old)state.tokens=Math.min(cap*SCALE,old.tokens+(old.version===policy.version?Math.min(time-old.last,Math.ceil(cap*SCALE/parameter))*parameter:0));
        remaining=Math.floor(state.tokens/(cost*SCALE));if(remaining===0)retry=Math.ceil((cost*SCALE-state.tokens)/parameter);
      }else{
        state.events=(old?.events??[]).filter(e=>e.at>time-parameter);let used=state.events.reduce((sum,e)=>sum+e.cost,0);remaining=Math.max(0,Math.floor((cap-used)/cost));if(!remaining){for(const e of state.events){used-=e.cost;if(used+cost<=cap){retry=Math.max(1,e.at+parameter-now);break;}}}
      }
      return {key,state,cost,remaining,retry};
    });
    const allowed=previews.every(p=>p.remaining>0);let remaining:number|null=null;let retry=0;
    for(const p of previews){if(allowed){if(p.state.algorithm==='TOKEN_BUCKET')p.state.tokens-=p.cost*SCALE;else p.state.events.push({at:p.state.last,cost:p.cost});}this.states.set(p.key,p.state);const left=Math.max(0,p.remaining-(allowed?1:0));remaining=remaining===null?left:Math.min(remaining,left);retry=Math.max(retry,p.retry);}
    return {allowed,remainingRequests:remaining,retryAfterMs:allowed?0:Math.max(1,retry),evaluatedAtMs:Date.now(),approximate:true,source:local.length?'local':'open',shadowUnavailable:scopes.some(s=>s.policy.shadow),shadowDenied:0};
  }
}
export function redisUnavailable(error:unknown):boolean {
  if(!(error instanceof Error))return false;
  const code=(error as Error & {code?:string}).code;
  if(error.name==='ReplyError')return /^(LOADING|READONLY|MASTERDOWN|CLUSTERDOWN|TRYAGAIN)\b/.test(error.message);
  return ['ECONNREFUSED','ECONNRESET','ETIMEDOUT','EPIPE','ENETUNREACH','EHOSTUNREACH','ENOTFOUND'].includes(code??'') || /^(Connection is closed\.|Connection is closed|Command timed out|Stream isn't writeable and enableOfflineQueue options is false|Reached the max retries per request limit)/.test(error.message);
}
export class ResilientLimiter implements QuotaEngine {
  private degraded=false;
  constructor(private readonly primary:QuotaEngine,private readonly fallback:BoundedFallback,private readonly metrics:Observability){}
  async consume(scopes:readonly ScopedQuota[],requestId?:string):Promise<HierarchicalDecision>{
    // Validate before fail-open is possible, including scope identity and numeric policy ranges.
    if(requestId!==undefined&&!/^[A-Za-z0-9_-]{1,128}$/.test(requestId))throw new RangeError('Invalid request ID');
    if(scopes.length!==3||new Set(scopes.map(s=>s.identity.tenantId)).size!==1||new Set(scopes.map(s=>s.identity.policyId)).size!==3)throw new RangeError('Invalid hierarchy');for(const s of scopes){quotaKeys(s.identity);validatePolicy(s.policy,s.cost);}
    let result:HierarchicalDecision;
    try{result=await this.primary.consume(scopes,requestId);if(this.degraded){this.degraded=false;this.metrics.inc('redis_recoveries');this.metrics.event('redis.recovered');}this.metrics.inc('quota_redis');}
    catch(error){if(!redisUnavailable(error))throw error;if(!this.degraded){this.degraded=true;this.metrics.inc('redis_outages');this.metrics.event('redis.unavailable');}
      if(scopes.some(s=>!s.policy.shadow&&(s.policy.failureMode??'CLOSED')==='CLOSED')){this.metrics.inc('quota_closed');throw new HttpError(503,'REDIS_UNAVAILABLE');}
      try{result=this.fallback.consume(scopes);}catch(e){this.metrics.inc('quota_closed');throw e;}this.metrics.inc(result.source==='local'?'quota_local':'quota_open');if(result.shadowUnavailable)this.metrics.inc('shadow_unavailable');
    }
    if(!result.allowed)this.metrics.inc('quota_rejected');if(result.shadowDenied)this.metrics.inc('shadow_denied',result.shadowDenied);return result;
  }
  snapshot(){return {redisDecisionState:this.degraded?'degraded':'normal',fallbackEntries:this.fallback.size,scope:'single-instance'};}
}
