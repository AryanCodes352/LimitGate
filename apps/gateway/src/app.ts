import express from 'express';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { Readiness } from '@limitgate/shared';
import { adminRouter, proxyRouter, gatewayError, type GatewayControl } from './control/routes.js';
import { DemoAdmission,cachedReadiness,dashboardCsp } from './public-demo.js';
export function createApp(readiness: () => Promise<Readiness>, control?: GatewayControl, demo?: {dashboardDir:string; redisMode:'embedded'|'remote'}) {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req,res,next)=>{res.set({'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'; sandbox"});next();});
  if(control?.metrics)app.use((req,res,next)=>{const id=randomUUID();res.set('X-Request-Id',id);const start=performance.now();const area=req.path.startsWith('/api/')||req.path==='/api'?'api':req.path.startsWith('/admin/')||req.path==='/admin'?'admin':req.path.startsWith('/health/')?'health':'other';let done=false;const record=(status:number)=>{if(!done){done=true;control.metrics!.request(id,area,status,start);}};res.once('finish',()=>record(res.statusCode));res.once('close',()=>record(res.writableEnded?res.statusCode:499));next();});
  // The public demo has deliberately low, bounded process-wide ingress limits.
  // They are separate from tenant quotas and do not change normal/local benchmarks.
  if(demo){
    const gate=new DemoAdmission();
    app.use(['/api','/admin'],(_req,res,next)=>{
      if(!gate.allow()){res.set({'Cache-Control':'no-store','Retry-After':'1'}).status(429).json({error:'DEMO_INGRESS_LIMIT'});return;}
      next();
    });
  }
  const getReadiness=demo?cachedReadiness(readiness):readiness;
  app.get('/health/live', (_req, res) => { res.json({ status: 'alive' }); });
  app.get('/health/ready', async (_req, res) => {
    const result = await getReadiness();
    res.status(result.status === 'ready' ? 200 : 503).json({...result, instanceMode: demo ? (demo.redisMode==='embedded'?'hosted-embedded':'hosted-remote') : 'local'});
  });
  if (control) { app.use('/admin', adminRouter(control)); app.use('/api', proxyRouter(control)); }
  if(demo)app.use(express.static(demo.dashboardDir,{index:'index.html',dotfiles:'deny',setHeaders(res){res.setHeader('Content-Security-Policy',dashboardCsp);res.setHeader('Cache-Control','no-store');}}));
  app.use((_req, res) => { res.status(404).json({ error: 'NOT_FOUND' }); });
  app.use(gatewayError);
  return app;
}
