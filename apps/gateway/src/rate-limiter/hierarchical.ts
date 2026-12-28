import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Redis } from 'ioredis';
import { quotaKeys, validatePolicy, type Policy, type QuotaIdentity } from './types.js';
export interface ScopedQuota { identity: QuotaIdentity; policy: Policy; cost: number }
export interface HierarchicalDecision { allowed: boolean; remainingRequests: number | null; retryAfterMs: number; evaluatedAtMs: number; approximate: boolean; shadowDenied?: number; source?: 'redis' | 'local' | 'open'; shadowUnavailable?: boolean }
export interface QuotaEngine { consume(scopes: readonly ScopedQuota[], requestId?: string): Promise<HierarchicalDecision> }
const source = readFileSync(new URL('./scripts/hierarchy.lua', import.meta.url), 'utf8');
const sha = createHash('sha1').update(source).digest('hex');
export class HierarchicalLimiter implements QuotaEngine {
  constructor(private readonly redis: Pick<Redis, 'evalsha' | 'eval'>) {}
  async consume(scopes: readonly ScopedQuota[], requestId: string = randomUUID()): Promise<HierarchicalDecision> {
    if (scopes.length !== 3 || new Set(scopes.map(s => s.identity.tenantId)).size !== 1 || new Set(scopes.map(s => s.identity.policyId)).size !== 3 || !/^[A-Za-z0-9_-]{1,128}$/.test(requestId)) throw new RangeError('Three unique policies in one tenant required');
    const keys: string[] = []; const args: (string | number)[] = [scopes.length, requestId];
    for (const { identity, policy, cost } of scopes) {
      validatePolicy(policy, cost); keys.push(...quotaKeys(identity, policy.shadow===true), ...quotaKeys(identity, policy.shadow!==true));
      args.push(policy.algorithm, policy.version, policy.capacity, policy.algorithm === 'TOKEN_BUCKET' ? policy.refillMilliPerSecond : policy.windowMs, cost, policy.shadow?1:0);
    }
    let raw: unknown;
    try { raw = await this.redis.evalsha(sha, keys.length, ...keys, ...args); }
    catch (e) { if (!(e instanceof Error) || !/^NOSCRIPT(?: |$)/.test(e.message)) throw e; raw = await this.redis.eval(source, keys.length, ...keys, ...args); }
    if (!Array.isArray(raw) || raw.length !== 7 || raw.some(n => !Number.isSafeInteger(n) || n < 0)) throw new Error('Invalid hierarchical Redis response');
    const [allowed, remainingRequests, retryAfterMs, evaluatedAtMs, approximate, shadowDenied, enforcedCount] = raw as [number, number, number, number, number, number, number];
    if (![0,1].includes(allowed) || ![0,1].includes(approximate) || shadowDenied > 3 || enforcedCount > 3 || (allowed === 1 ? retryAfterMs !== 0 : retryAfterMs === 0)) throw new Error('Invalid hierarchical Redis response');
    return { allowed: allowed === 1, remainingRequests: enforcedCount ? remainingRequests : null, retryAfterMs, evaluatedAtMs, approximate: approximate === 1, shadowDenied, source: 'redis' };
  }
}
