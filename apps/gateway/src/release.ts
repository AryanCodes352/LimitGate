import { createServer } from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { dependencies } from './dependencies.js';

const config=loadConfig();
const db=new URL(config.databaseUrl),redisUrl=new URL(config.redisUrl);
const embedded=process.env.LIMITGATE_EMBEDDED_REDIS==='1';
if(!config.adminToken||!/^[0-9a-f]{64}$/i.test(config.adminToken))throw new Error('Public deployment requires a random 64-hex operator credential');
if(!['postgres:','postgresql:'].includes(db.protocol)||['localhost','127.0.0.1'].includes(db.hostname)||db.searchParams.get('sslmode')!=='verify-full')throw new Error('Public deployment requires a dedicated remote PostgreSQL TLS verify-full URL');
if(config.origins.size!==1||!config.origins.has('http://127.0.0.1:4101'))throw new Error('Public demo may only access its private mock upstream');
if(embedded?!(redisUrl.protocol==='redis:'&&redisUrl.hostname==='127.0.0.1'&&redisUrl.port==='56379'&&['','/'].includes(redisUrl.pathname)&&!redisUrl.username&&!redisUrl.password&&!redisUrl.search):redisUrl.protocol!=='rediss:')throw new Error('Use explicit bounded embedded Redis or a dedicated TLS Redis URL');
const port=Number(process.env.PORT??10000);if(!Number.isInteger(port)||port<1024||port>65535||[4101,56379].includes(port))throw new Error('Invalid public port');
const dashboardDir=resolve('apps/dashboard/dist');if(!existsSync(resolve(dashboardDir,'index.html')))throw new Error('Dashboard build missing');
const deps=dependencies(config);
let child:ChildProcess|undefined;
const upstream=createServer((req,res)=>{
  if(req.method==='GET'&&req.url==='/products'){res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({items:[],source:'LimitGate private demo upstream'}));return;}
  res.writeHead(404,{'Content-Type':'application/json'}).end('{"error":"NOT_FOUND"}');
});
const server=createApp(deps.readiness,deps.control,{dashboardDir,redisMode:embedded?'embedded':'remote'});
const listener=createServer(server);listener.headersTimeout=10000;listener.requestTimeout=15000;listener.keepAliveTimeout=5000;listener.maxHeadersCount=50;
let shuttingDown=false;
async function shutdown(code=0){
 if(shuttingDown)return;shuttingDown=true;
 listener.close();listener.closeAllConnections();upstream.close();upstream.closeAllConnections();
 try{await deps.close();}finally{child?.kill();process.exitCode=code;}
}
process.once('SIGTERM',()=>void shutdown());process.once('SIGINT',()=>void shutdown());
try{
 if(embedded){
   // Explicit single-instance ephemeral demo, never automatically switches from remote Redis.
   child=spawn('redis-server',['--bind','127.0.0.1','--port','56379','--protected-mode','yes','--save','','--appendonly','no','--maxmemory','32mb','--maxmemory-policy','noeviction'],{stdio:['ignore','ignore','ignore']});
   child.once('error',()=>void shutdown(1));child.once('exit',()=>{if(!shuttingDown)void shutdown(1);});
   await once(child,'spawn');
   // Wait for the child to bind without logging URLs or credentials.
   await new Promise(r=>setTimeout(r,300));
 }
 upstream.listen(4101,'127.0.0.1');await once(upstream,'listening');await deps.connect();
 if(shuttingDown)throw new Error('Public startup interrupted');
 listener.listen(port,'0.0.0.0');await once(listener,'listening');
 console.info('LimitGate public demo started; operator authentication required; mock upstream is loopback only.');
}catch{console.error('LimitGate public startup failed');await shutdown(1);}
