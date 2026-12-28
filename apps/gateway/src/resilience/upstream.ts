import { performance } from 'node:perf_hooks';
import { HttpError } from '../control/validation.js';
import type { Observability } from './metrics.js';
type State='CLOSED'|'OPEN'|'HALF_OPEN';
export class CircuitBreaker {
  private state:State='CLOSED';private failures=0;private openedAt=0;private generation=0;
  constructor(private readonly threshold=5,private readonly resetMs=10_000,private readonly clock:()=>number=()=>performance.now(),private readonly onTransition:(state:State)=>void=()=>{}){if(!Number.isSafeInteger(threshold)||!Number.isSafeInteger(resetMs)||threshold<1||resetMs<1)throw new RangeError('Invalid breaker limits');}
  private set(state:State){this.state=state;this.generation++;if(state==='OPEN')this.openedAt=this.clock();this.onTransition(state);}
  acquire():(success:boolean)=>void {
    if(this.state==='OPEN'){if(this.clock()-this.openedAt<this.resetMs)throw new HttpError(503,'CIRCUIT_OPEN');this.set('HALF_OPEN');}
    else if(this.state==='HALF_OPEN')throw new HttpError(503,'CIRCUIT_OPEN');
    const generation=this.generation;let finished=false;
    return success=>{if(finished)return;finished=true;if(generation!==this.generation)return;if(this.state==='HALF_OPEN'){if(success){this.failures=0;this.set('CLOSED');}else this.set('OPEN');return;}if(success)this.failures=0;else if(++this.failures>=this.threshold)this.set('OPEN');};
  }
  snapshot(){return {state:this.state,consecutiveFailures:this.failures,retryAfterMs:this.state==='OPEN'?Math.max(0,this.resetMs-(this.clock()-this.openedAt)):0};}
}
export class UpstreamGuard {
  private active=0;private readonly origins=new Map<string,{active:number;breaker:CircuitBreaker}>();
  constructor(origins:ReadonlySet<string>,private readonly metrics:Observability,private readonly globalLimit=64,private readonly perOriginLimit=16,threshold=5,resetMs=10_000,clock?:()=>number){if(origins.size>32||!Number.isSafeInteger(globalLimit)||!Number.isSafeInteger(perOriginLimit)||globalLimit<1||perOriginLimit<1)throw new RangeError('Invalid guard limits');for(const origin of origins)this.origins.set(origin,{active:0,breaker:new CircuitBreaker(threshold,resetMs,clock, state=>metrics.event('circuit.transition',`${origin} ${state}`))});}
  enterGlobal(){if(this.active>=this.globalLimit){this.metrics.inc('backpressure_rejected');this.metrics.inc('global_backpressure_rejected');throw new HttpError(503,'GATEWAY_OVERLOADED');}this.active++;let done=false;return ()=>{if(!done){done=true;this.active--;}};}
  enterOrigin(origin:string){const state=this.origins.get(origin);if(!state)throw new HttpError(503,'UPSTREAM_NOT_AVAILABLE');if(state.active>=this.perOriginLimit){this.metrics.inc('backpressure_rejected');this.metrics.inc('upstream_backpressure_rejected');throw new HttpError(503,'UPSTREAM_OVERLOADED');}let complete:(success:boolean)=>void;try{complete=state.breaker.acquire();}catch(e){this.metrics.inc('circuit_rejected');throw e;}state.active++;let done=false;return (success:boolean)=>{if(done)return;done=true;state.active--;complete(success);this.metrics.inc(success?'upstream_success':'upstream_failure');};}
  snapshot(){return {global:{active:this.active,limit:this.globalLimit},upstreams:[...this.origins].map(([origin,s])=>({origin,active:s.active,limit:this.perOriginLimit,...s.breaker.snapshot()})),scope:'single-instance'};}
}
