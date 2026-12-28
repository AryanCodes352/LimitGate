import { describe, expect, it, vi } from 'vitest';
import { RedisLimiter, parseDecision, quotaKeys, validatePolicy, type Policy } from './index.js';
const identity = { tenantId: 'tenant-a', policyId: 'policy-a' };
const token: Policy = { algorithm: 'TOKEN_BUCKET', capacity: 10, refillMilliPerSecond: 1000, version: 1 };
const log: Policy = { algorithm: 'SLIDING_LOG', capacity: 10, windowMs: 60_000, version: 1 };
const counter: Policy = { algorithm: 'SLIDING_COUNTER', capacity: 10, windowMs: 60_000, version: 1 };
describe('limiter contract', () => {
  it.each([token, log, counter])('accepts valid $algorithm parameters', policy => { expect(() => validatePolicy(policy, 1)).not.toThrow(); });
  it.each([0, -1, 1.5, Number.NaN, Infinity, 11])('rejects invalid cost %s', cost => { expect(() => validatePolicy(token, cost)).toThrow(RangeError); });
  it.each([0, -1, 1.1, 1_000_001])('rejects invalid capacity %s', capacity => { expect(() => validatePolicy({ ...token, capacity }, 1)).toThrow(RangeError); });
  it('rejects invalid rates, windows and policy versions', () => {
    expect(() => validatePolicy({ ...token, refillMilliPerSecond: 0 }, 1)).toThrow();
    expect(() => validatePolicy({ ...log, windowMs: 86_400_001 }, 1)).toThrow();
    expect(() => validatePolicy({ ...counter, version: 0 }, 1)).toThrow();
  });
  it('bounds log cardinality and requires unit costs', () => {
    expect(() => validatePolicy({ ...log, capacity: 10_001 }, 1)).toThrow();
    expect(() => validatePolicy(log, 2)).toThrow();
  });
  it('keeps stable keys and isolates tenants; rejects hash-tag injection', () => {
    expect(quotaKeys(identity)).toEqual(['limitgate:v1:{tenant-a}:policy:policy-a:state', 'limitgate:v1:{tenant-a}:policy:policy-a:events']);
    expect(quotaKeys({ ...identity, tenantId: 'tenant-b' })[0]).not.toEqual(quotaKeys(identity)[0]);
    expect(() => quotaKeys({ ...identity, tenantId: 'x}{evil' })).toThrow();
  });
  it('labels approximate counter decisions and rejects malformed responses', () => {
    expect(parseDecision([0, 0, 15, 100], counter)).toMatchObject({ allowed: false, accuracy: 'approximate', retryAfterMs: 15 });
    expect(parseDecision([1, 3, 0, 100], token)).toMatchObject({ allowed: true, accuracy: 'exact' });
    expect(() => parseDecision([0, 0, 0, 100], log)).toThrow();
    expect(() => parseDecision([1, 12, 0, 100], log)).toThrow();
    expect(() => parseDecision(['1', 0, 0, 100], log)).toThrow();
  });
  it('retries only NOSCRIPT with the identical arguments and Lua source', async () => {
    const evalsha = vi.fn(async () => { throw new Error('NOSCRIPT No matching script'); });
    const evaluate = vi.fn(async () => [1, 9, 0, 100]);
    const limiter = new RedisLimiter({ evalsha, eval: evaluate });
    await expect(limiter.consume(identity, token, 1, 'request-a')).resolves.toMatchObject({ allowed: true });
    expect(evalsha).toHaveBeenCalledTimes(1);
    expect(evaluate).toHaveBeenCalledWith(expect.stringContaining("redis.call('TIME')"), 1, quotaKeys(identity)[0], 1, 10, 1000, 1, 'request-a');
  });
  it('does not replay ambiguous timeouts or invalid parameters', async () => {
    const evalsha = vi.fn(async () => { throw new Error('Command timed out'); });
    const evaluate = vi.fn(async () => [1, 9, 0, 100]);
    const limiter = new RedisLimiter({ evalsha, eval: evaluate });
    await expect(limiter.consume(identity, token)).rejects.toThrow('timed out');
    await expect(limiter.consume(identity, token, 0)).rejects.toThrow('cost');
    expect(evalsha).toHaveBeenCalledTimes(1);
    expect(evaluate).not.toHaveBeenCalled();
  });
  it('passes exactly two co-located keys for the exact log', async () => {
    const evalsha = vi.fn(async () => [1, 9, 0, 100]);
    const evaluate = vi.fn(async () => [1, 9, 0, 100]);
    await new RedisLimiter({ evalsha, eval: evaluate }).consume(identity, log, 1, 'request-b');
    expect(evalsha).toHaveBeenCalledWith(expect.stringMatching(/^[0-9a-f]{40}$/), 2, ...quotaKeys(identity), 1, 10, 60_000, 1, 'request-b');
  });
});
