import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { validatePolicy, type Policy } from '../rate-limiter/types.js';
export class HttpError extends Error { constructor(readonly status: number, readonly code: string) { super(code); } }
export function record(v: unknown): Record<string, unknown> { if (!v || typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400,'INVALID_BODY'); return v as Record<string,unknown>; }
export function text(v: unknown, max = 100): string { if (typeof v !== 'string' || !v.trim() || v.length > max) throw new HttpError(400,'INVALID_STRING'); return v.trim(); }
export function uuid(v: unknown): string { if (typeof v !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) throw new HttpError(400,'INVALID_ID'); return v.toLowerCase(); }
export function whole(v: unknown, min: number, max: number): number { if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) throw new HttpError(400,'INVALID_INTEGER'); return v; }
export const methods = new Set(['GET','HEAD','POST','PUT','PATCH','DELETE']);
export function routePath(v: unknown): string { if (typeof v !== 'string' || v.length > 256 || !/^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)?$/.test(v)) throw new HttpError(400,'INVALID_ROUTE'); return v; }
export function routeMethod(v: unknown): string { if (typeof v !== 'string' || !methods.has(v)) throw new HttpError(400,'INVALID_METHOD'); return v; }
export function digest(value: string): string { return createHash('sha256').update(value).digest('hex'); }
export function equalsDigest(a: string, b: string): boolean { return /^[0-9a-f]{64}$/.test(a) && /^[0-9a-f]{64}$/.test(b) && timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex')); }
export function createApiKey() { const prefix = randomBytes(12).toString('hex'); const token = `lgk_${prefix}.${randomBytes(32).toString('base64url')}`; return { prefix, token, digest: digest(token) }; }
export function keyPrefix(key: unknown): string { if (typeof key !== 'string') throw new HttpError(401,'INVALID_API_KEY'); const match = /^lgk_([0-9a-f]{24})\.[A-Za-z0-9_-]{43}$/.exec(key); if (!match?.[1]) throw new HttpError(401,'INVALID_API_KEY'); return match[1]; }
export function parsePolicy(body: Record<string,unknown>, version: number): Policy {
  const capacity = whole(body.capacity,1,1_000_000); let p: Policy;
  if(body.algorithm==='TOKEN_BUCKET') p={algorithm:body.algorithm,capacity,version,refillMilliPerSecond:whole(body.refillMilliPerSecond,1,1_000_000_000)};
  else if(body.algorithm==='SLIDING_LOG'||body.algorithm==='SLIDING_COUNTER') p={algorithm:body.algorithm,capacity,version,windowMs:whole(body.windowMs,1,86_400_000)};
  else throw new HttpError(400,'INVALID_ALGORITHM');
  try { validatePolicy(p,1); } catch { throw new HttpError(400,'INVALID_POLICY'); }
  if(body.shadow!==undefined && typeof body.shadow!=='boolean' || body.failureMode!==undefined && (typeof body.failureMode!=='string'||!['OPEN','CLOSED','LOCAL'].includes(body.failureMode))) throw new HttpError(400,'INVALID_POLICY_MODE');
  return {...p,shadow:body.shadow===true,failureMode:body.failureMode==='OPEN'||body.failureMode==='LOCAL'?body.failureMode:'CLOSED'};
}
export function allowedOrigin(value: unknown, allowlist: ReadonlySet<string>): string {
  // Only exact IPv4 loopback HTTP origins in M3. No hostname, path, credentials, alternate IP spelling or DNS resolution.
  if(typeof value!=='string' || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(value) || !allowlist.has(value)) throw new HttpError(400,'UPSTREAM_NOT_ALLOWLISTED');
  try { const u=new URL(value); if(u.origin!==value || u.port==='' || Number(u.port)>65535) throw new Error(); } catch { throw new HttpError(400,'UPSTREAM_NOT_ALLOWLISTED'); }
  return value;
}
