export type Algorithm = 'TOKEN_BUCKET'|'SLIDING_LOG'|'SLIDING_COUNTER';
export type FailureMode = 'CLOSED'|'OPEN'|'LOCAL';
export type Policy = {id:string;scope:string;clientId:string|null;endpointId:string|null;activeVersion:number;active:{algorithm:Algorithm;capacity:number;refillMilliPerSecond:number|null;windowMs:number|null;shadow:boolean;failureMode:FailureMode}};
export type Tenant = {id:string;name:string;createdAt:string;_count:{clients:number;endpoints:number;policies:number}};
export type Detail = Tenant & {clients:{id:string;name:string}[];endpoints:{id:string;method:string;path:string;cost:number;upstream:{baseUrl:string;enabled:boolean}}[];policies:Policy[]};
export type Key = {id:string;prefix:string;createdAt:string;expiresAt:string|null;revokedAt:string|null;apiKey?:string};
export type Audit = {id:string;actorId:string;action:string;targetId:string;details:unknown;createdAt:string};
export type Health = {status:string;postgres:string;redis:string;instanceMode?:string};
export type Metrics = {requests:number;statuses:Record<string,number>;counters:Record<string,number>;latency:{meanMs:number|null;p50UpperMs:number|null;p95UpperMs:number|null;p99UpperMs:number|null;histogram:{upperBoundsMs:(number|null)[];counts:number[]}};process:{uptimeSeconds:number;rssBytes:number;heapUsedBytes:number;cpuUsageMicros:{user:number;system:number}};recentEvents:{type:string;at:string;detail?:string}[];resilience?:{redisDecisionState:string;fallbackEntries:number;scope:string};upstream?:{global:{active:number;limit:number};upstreams:{origin:string;active:number;limit:number;state:string;retryAfterMs:number}[]}};
export async function request<T>(path:string,token:string,method='GET',body?:unknown,signal?:AbortSignal):Promise<T>{
  const res=await fetch(path,{method,headers:{authorization:'Bearer '+token,...(body===undefined?{}:{'content-type':'application/json'})},cache:'no-store',...(body===undefined?{}:{body:JSON.stringify(body)}),...(signal?{signal}:{})});
  const data=await res.json() as T & {error?:string};
  if(!res.ok)throw new Error(data.error||'HTTP '+res.status);
  return data;
}
export function compare(capacity:number,windowMs:number,intervalMs:number,count:number){
  let tokens=capacity;let previous=0,current=0,bucket=0;const log:number[]=[];let last=0;
  return Array.from({length:count},(_,i)=>{const t=i*intervalMs;tokens=Math.min(capacity,tokens+(t-last)*capacity/windowMs);last=t;const token=tokens>=1;if(token)tokens--;while(log.length&&log[0]!<=t-windowMs)log.shift();const exact=log.length<capacity;if(exact)log.push(t);const b=Math.floor(t/windowMs);if(b!==bucket){previous=b-bucket===1?current:0;current=0;bucket=b;}const estimate=current+previous*(1-(t%windowMs)/windowMs);const counter=estimate+1<=capacity;if(counter)current++;return {t,token,exact,counter};});
}
