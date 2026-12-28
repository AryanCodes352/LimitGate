import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import os from 'node:os';
type Metric={values:Record<string,number>};
type Scenario={scenario:string;exitCode:number;accepted:number;metrics:Record<string,Metric>;updateError:string|null};
type Report={completed:boolean;results:Scenario[]};
type Evaluation={scenario:string;accepted:number;requestRps:number;successRps:number;p95Ms:number;addedP95Ms:number;unexpectedErrorRate:number;droppedIterations:number;pass:boolean};
const rates=[100,250,500] as const;
const stamp=new Date().toISOString().replace(/[:.]/g,'-');
const out=resolve('.local','benchmarks','sweeps',stamp);await mkdir(out,{recursive:true});
const results:{rate:number;runId:string;status:'completed'|'blocked'|'not_attempted';exitCode?:number;normal?:Evaluation;duringUpdate?:Evaluation;reason?:string}[]=[];
const summary={createdAt:new Date().toISOString(),scope:'local capacity sweep, one bounded run per rate, same 15s 100 VUs, cold gateway and dynamic update',hardware:{platform:os.platform(),arch:os.arch(),logicalCpus:os.cpus().length,cpuModel:os.cpus()[0]?.model,totalMemoryBytes:os.totalmem()},results,maxSustainableNormalRps:null as number|null,maxSustainableDuringUpdatesRps:null as number|null};
const get=(s:Scenario,key:string,metric:string)=>s.metrics[key]?.values[metric];
function evaluate(s:Scenario,d:Scenario,rate:number):Evaluation{
 const requestRps=get(s,'http_reqs','rate')??NaN,p95Ms=get(s,'http_req_duration','p(95)')??NaN,addedP95Ms=p95Ms-(get(d,'http_req_duration','p(95)')??NaN);
 const unexpectedErrorRate=get(s,'unexpected_errors','rate')??NaN,droppedIterations=get(s,'dropped_iterations','count')??NaN,n=get(s,'http_reqs','count')??NaN;
 const successRps=requestRps*s.accepted/n;
 // Offered rate is constant-arrival rate; accept the entire scheduled workload,
 // rather than falsely treating a sub-second tail at test end as lost arrivals.
 // Allow the unchanged <0.1% error budget; successful throughput is reported separately.
 const pass=s.exitCode===0&&d.exitCode===0&&Number.isFinite(addedP95Ms)&&addedP95Ms<10&&unexpectedErrorRate<.001&&droppedIterations===0&&n>=rate*15&&d.accepted>=rate*15&&s.updateError==null;
 return {scenario:s.scenario,accepted:s.accepted,requestRps,successRps,p95Ms,addedP95Ms,unexpectedErrorRate,droppedIterations,pass};
}
let blocked=false;
for(const rate of rates){
 const runId=stamp+'-'+rate;
 if(blocked){results.push({rate,runId,status:'not_attempted',reason:'Earlier shared infrastructure startup blocked; no repeated retries.'});continue;}
 const run=spawnSync(process.execPath,['node_modules/tsx/dist/cli.mjs','scripts/benchmark.ts','capacity'],{stdio:'inherit',windowsHide:true,env:{...process.env,LG_RATE:String(rate),LG_SECONDS:'15',LG_RUN_ID:runId}});
 let report:Report|undefined;
 try{report=JSON.parse(await readFile(resolve('.local','benchmarks',runId,'report.json'),'utf8')) as Report;}catch{/* preserve process failure */}
 const direct=report?.results.find(r=>r.scenario==='direct'),gateway=report?.results.find(r=>r.scenario==='gateway'),update=report?.results.find(r=>r.scenario==='update');
 if(!report?.completed||!direct||!gateway||!update){results.push({rate,runId,status:'blocked',exitCode:run.status??1,reason:'Incomplete report; full scenario set did not execute.'});blocked=true;}
 else {const normal=evaluate(gateway,direct,rate),duringUpdate=evaluate(update,direct,rate);results.push({rate,runId,status:'completed',exitCode:run.status??1,normal,duringUpdate});if(normal.pass)summary.maxSustainableNormalRps=rate;if(normal.pass&&duringUpdate.pass)summary.maxSustainableDuringUpdatesRps=rate;}
 await writeFile(resolve(out,'summary.json'),JSON.stringify(summary,null,2));
}
await writeFile(resolve(out,'summary.json'),JSON.stringify(summary,null,2));console.log(JSON.stringify(summary,null,2));console.log('Capacity sweep summary: '+resolve(out,'summary.json'));
if(results.some(r=>r.status!=='completed'||!r.normal?.pass||!r.duringUpdate?.pass))process.exitCode=1;
