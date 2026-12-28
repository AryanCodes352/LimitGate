/* global __ENV */
import http from 'k6/http';
import { Counter, Rate } from 'k6/metrics';
import exec from 'k6/execution';

const scenario=__ENV.LG_SCENARIO;
const bases=[__ENV.LG_GATEWAY_A,__ENV.LG_GATEWAY_B,__ENV.LG_UPSTREAM];
for(const url of bases)if(!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(url||''))throw new Error('Only dedicated literal IPv4 loopback URLs allowed');
const sustained=['direct','gateway','update'].includes(scenario);
const rate=Number(__ENV.LG_RATE||500),seconds=Number(__ENV.LG_SECONDS||15);
if(!Number.isInteger(rate)||rate<1||rate>500||!Number.isInteger(seconds)||seconds<1||seconds>60)throw new Error('Local benchmark bound exceeded');
const exact=['shared','weighted','isolation'].includes(scenario);
const accepted=new Counter('accepted_requests'),denied=new Counter('quota_denials'),unexpected=new Rate('unexpected_errors'),acceptedA=new Counter('accepted_tenant_a'),acceptedB=new Counter('accepted_tenant_b'),unintended=new Counter('unintended_rejections');
export const options={discardResponseBodies:true,summaryTrendStats:['avg','min','med','p(95)','p(99)','max'],scenarios:{local:sustained?{executor:'constant-arrival-rate',rate,timeUnit:'1s',duration:seconds+'s',preAllocatedVUs:100,maxVUs:100}:{executor:'shared-iterations',vus:20,iterations:100,maxDuration:'30s'}},thresholds:{unexpected_errors:['rate<0.001'],unintended_rejections:['count==0'],...(sustained?{dropped_iterations:['count==0']}:{})}};
export default function(){
 const i=exec.scenario.iterationInTest;
 const direct=scenario==='direct',secondary=scenario==='shared'&&i%2===1;
 const isolated=scenario==='isolation'&&i%2===1;
 const base=direct?bases[2]:bases[secondary?1:0];
 const key=isolated?__ENV.LG_KEY_B:__ENV.LG_KEY_A;
 const path=scenario==='slow'?'/slow':scenario==='circuit'?'/fail':'/products';
 const response=http.get(base+(direct?'':'/api')+path,{headers:direct?{}:{'x-api-key':key},redirects:0,timeout:'5s',tags:{name:scenario}});
 const allow=response.status===200,quota=response.status===429;
 const expectedFailure=(scenario==='slow'&&[503,504].includes(response.status))||(scenario==='circuit'&&[502,503,500].includes(response.status))||(scenario==='outage'&&response.status===503);
 accepted.add(allow?1:0);denied.add(quota?1:0);unexpected.add(!allow&&!(exact&&quota)&&!expectedFailure);
 acceptedA.add(allow&&!isolated?1:0);acceptedB.add(allow&&isolated?1:0);unintended.add(!exact&&scenario!=='slow'&&scenario!=='circuit'&&scenario!=='outage'&&quota?1:0);
}
export function handleSummary(data){return { [__ENV.LG_SUMMARY]: JSON.stringify(data,null,2) };}
