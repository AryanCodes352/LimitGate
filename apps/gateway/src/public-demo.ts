import { performance } from 'node:perf_hooks';
import type { Readiness } from '@limitgate/shared';

/** Fixed-sized global gate; never trusts reverse-proxy IP headers. Demo only. */
export class DemoAdmission {
  private tokens:number;
  private updated:number;
  constructor(private readonly rate=5,private readonly burst=10,private readonly clock=()=>performance.now()){
    if(!Number.isFinite(rate)||rate<=0||!Number.isInteger(burst)||burst<1)throw new RangeError('Invalid demo gate');
    this.tokens=burst;this.updated=clock();
  }
  allow(){const now=this.clock();this.tokens=Math.min(this.burst,this.tokens+Math.max(0,now-this.updated)*this.rate/1000);this.updated=now;if(this.tokens<1)return false;this.tokens--;return true;}
}
export function cachedReadiness(probe:()=>Promise<Readiness>,ttlMs=15000,clock=()=>performance.now()){
  let cached:Readiness|undefined,at=0,pending:Promise<Readiness>|undefined;
  return async():Promise<Readiness>=>{
    if(cached&&clock()-at<ttlMs)return cached;
    if(!pending)pending=Promise.resolve().then(probe).catch(()=>({status:'not_ready' as const,postgres:'down' as const,redis:'down' as const})).then(result=>{cached=result;at=clock();return result;}).finally(()=>{pending=undefined;});
    return pending;
  };
}
export const dashboardCsp="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
