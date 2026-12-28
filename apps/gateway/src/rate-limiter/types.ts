import type { Algorithm } from '@limitgate/shared';
export const MAX_CAPACITY = 1_000_000;
export const MAX_LOG_CAPACITY = 10_000;
export const MAX_WINDOW_MS = 86_400_000;
export const MAX_REFILL_MILLI_PER_SECOND = 1_000_000_000;
export type FailureMode = 'OPEN' | 'CLOSED' | 'LOCAL';
export type Policy = Readonly<{ version: number; capacity: number; shadow?: boolean; failureMode?: FailureMode } & (
  | { algorithm: 'TOKEN_BUCKET'; refillMilliPerSecond: number }
  | { algorithm: 'SLIDING_LOG' | 'SLIDING_COUNTER'; windowMs: number }
)>;
export interface QuotaIdentity { tenantId: string; policyId: string }
export interface Decision {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
  evaluatedAtMs: number;
  algorithm: Algorithm;
  accuracy: 'exact' | 'approximate';
}
function integer(value: number, min: number, max: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(`Invalid ${field}`);
}
export function validatePolicy(policy: Policy, cost: number): void {
  if (policy.shadow !== undefined && typeof policy.shadow !== 'boolean' || policy.failureMode !== undefined && !['OPEN','CLOSED','LOCAL'].includes(policy.failureMode)) throw new RangeError('Invalid policy mode');
  integer(policy.version, 1, 2_147_483_647, 'version');
  switch (policy.algorithm) {
    case 'TOKEN_BUCKET':
      integer(policy.capacity, 1, MAX_CAPACITY, 'capacity');
      integer(policy.refillMilliPerSecond, 1, MAX_REFILL_MILLI_PER_SECOND, 'refillMilliPerSecond');
      break;
    case 'SLIDING_LOG':
      integer(policy.capacity, 1, MAX_LOG_CAPACITY, 'capacity');
      integer(policy.windowMs, 1, MAX_WINDOW_MS, 'windowMs');
      if (cost !== 1) throw new RangeError('Sliding Window Log accepts unit-cost requests only');
      break;
    case 'SLIDING_COUNTER':
      integer(policy.capacity, 1, MAX_CAPACITY, 'capacity');
      integer(policy.windowMs, 1, MAX_WINDOW_MS, 'windowMs');
      break;
    default: throw new RangeError('Unknown algorithm');
  }
  integer(cost, 1, policy.capacity, 'cost');
}
export function quotaKeys(identity: QuotaIdentity, shadow = false): readonly [string, string] {
  for (const id of [identity.tenantId, identity.policyId]) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new RangeError('Invalid quota identity');
  }
  // Tenant hash tag co-locates every policy of that tenant for future hierarchical Lua.
  // Version and algorithm are intentionally NOT part of the identity.
  const prefix = `limitgate:v1:{${identity.tenantId}}:policy:${identity.policyId}${shadow ? ":shadow" : ""}`;
  return [`${prefix}:state`, `${prefix}:events`];
}
export function parseDecision(raw: unknown, policy: Policy): Decision {
  if (!Array.isArray(raw) || raw.length !== 4 || raw.some(n => typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0)) throw new Error('Invalid Redis limiter response');
  const [allowed, remaining, retryAfterMs, evaluatedAtMs] = raw as [number, number, number, number];
  if ((allowed !== 0 && allowed !== 1) || remaining > policy.capacity || (allowed === 1 && retryAfterMs !== 0) || (allowed === 0 && retryAfterMs === 0)) throw new Error('Invalid Redis limiter response');
  return { allowed: allowed === 1, remaining, retryAfterMs, evaluatedAtMs, algorithm: policy.algorithm, accuracy: policy.algorithm === 'SLIDING_COUNTER' ? 'approximate' : 'exact' };
}
