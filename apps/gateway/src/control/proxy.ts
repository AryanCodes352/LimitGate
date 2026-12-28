import type { Request, Response } from 'express';
import { HttpError, routeMethod, routePath } from './validation.js';
const MAX_RESPONSE=1024*1024;
export async function proxyRequest(req:Request,res:Response,origin:string,path:string) {
  const method=routeMethod(req.method);routePath(path);
  const headers:Record<string,string>={accept:'application/json'};
  const timeout=AbortSignal.timeout(3000);const disconnected=new AbortController();const onClose=()=>{if(!res.writableEnded)disconnected.abort();};res.once('close',onClose);
  try {
  const options:RequestInit={method,headers,redirect:'manual',signal:AbortSignal.any([timeout,disconnected.signal])};
  if(Buffer.isBuffer(req.body)&&req.body.length){
    if(method==='GET'||method==='HEAD')throw new HttpError(400,'BODY_NOT_ALLOWED');
    if(req.headers['content-type']?.split(';')[0]!=='application/json')throw new HttpError(415,'UNSUPPORTED_CONTENT_TYPE');
    try { JSON.parse(req.body.toString('utf8')); } catch { throw new HttpError(400,'INVALID_JSON'); }
    headers['content-type']='application/json';options.body=new Uint8Array(req.body);
  }
  let upstream:globalThis.Response;
  try { upstream=await fetch(origin+path,options); } catch { throw new HttpError(timeout.aborted?504:502,timeout.aborted?'UPSTREAM_TIMEOUT':'UPSTREAM_UNAVAILABLE'); }
  if(upstream.status>=300&&upstream.status<400){await upstream.body?.cancel();throw new HttpError(502,'UPSTREAM_REDIRECT_BLOCKED');}
  if(method==='HEAD'||upstream.status===204||!upstream.body){res.status(upstream.status).end();return;}
  const type=upstream.headers.get('content-type')?.split(';')[0];if(type!=='application/json'){await upstream.body.cancel();throw new HttpError(502,'UPSTREAM_CONTENT_TYPE');}
  const reader=upstream.body.getReader();const chunks:Uint8Array[]=[];let size=0;
  try { while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>MAX_RESPONSE){await reader.cancel();throw new HttpError(502,'UPSTREAM_RESPONSE_TOO_LARGE');}chunks.push(value);} }
  catch(e){if(e instanceof HttpError)throw e;throw new HttpError(timeout.aborted?504:502,timeout.aborted?'UPSTREAM_TIMEOUT':'UPSTREAM_READ_FAILED');}finally{reader.releaseLock();}
  res.status(upstream.status).type('application/json').send(Buffer.concat(chunks));
  } finally {res.off('close',onClose);}
}
