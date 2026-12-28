import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdir,readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
const out=resolve('.local','benchmarks','diagnostics');await mkdir(out,{recursive:true});
const file=resolve(out,'direct-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json');
const server=createServer((_req,res)=>res.writeHead(200,{'content-type':'application/json'}).end('{"ok":true}'));
server.listen(0,'127.0.0.1');await once(server,'listening');
try{
 const address=server.address();if(!address||typeof address==='string')throw new Error('Expected loopback TCP server');
 const origin='http://127.0.0.1:'+address.port;
 const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^K6_|^(HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|DATABASE_URL|REDIS_URL|LIMITGATE_ADMIN_TOKEN)$/i.test(key)));
 const code=await new Promise<number>((ok,fail)=>{const child=spawn('k6',['run','--quiet','--no-usage-report','benchmarks/local.js'],{stdio:'inherit',windowsHide:true,env:{...env,NO_PROXY:'127.0.0.1,localhost',LG_SCENARIO:'direct',LG_RATE:'500',LG_SECONDS:'15',LG_GATEWAY_A:origin,LG_GATEWAY_B:origin,LG_UPSTREAM:origin,LG_SUMMARY:file}});child.on('error',fail);child.on('exit',c=>ok(c??1));});
 const data=JSON.parse(await readFile(file,'utf8')) as {metrics:Record<string,{values:Record<string,number>}>};
 console.log(JSON.stringify({scope:'direct-only load generator diagnostic; no gateway, Redis or database',exitCode:code,requests:data.metrics.http_reqs?.values,dropped:data.metrics.dropped_iterations?.values,errors:data.metrics.unexpected_errors?.values,latency:data.metrics.http_req_duration?.values,vus:data.metrics.vus_max?.values,raw:file},null,2));process.exitCode=code;
}finally{await new Promise<void>(r=>{server.close(()=>r());server.closeAllConnections();});}
