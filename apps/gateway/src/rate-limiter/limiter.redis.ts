import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { config } from 'dotenv';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RedisLimiter, quotaKeys, type Policy, type QuotaIdentity } from './index.js';
config({ quiet: true });
const url = new URL(process.env.REDIS_URL ?? 'redis://127.0.0.1:56379');
if (url.protocol !== 'redis:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.port !== '56379') throw new Error('Integration tests require the dedicated local Redis port 56379');
const options = { lazyConnect: true, enableOfflineQueue: false, autoResendUnfulfilledCommands: false, retryStrategy: () => null, connectTimeout: 1500, commandTimeout: 5000, maxRetriesPerRequest: 0 };
const redis = new Redis(url.toString(), options);
const second = new Redis(url.toString(), options);
redis.on('error', () => undefined);
second.on('error', () => undefined);
const a = new RedisLimiter(redis);
const b = new RedisLimiter(second);
const identities: QuotaIdentity[] = [];
function fresh(policyId: string = randomUUID()): QuotaIdentity {
  const id = { tenantId: `test-${randomUUID()}`, policyId };
  identities.push(id);
  return id;
}
async function nowMs() {
  const [seconds, microseconds] = await redis.time();
  return Number(seconds) * 1000 + Math.floor(Number(microseconds) / 1000);
}
const token: Policy = { algorithm: 'TOKEN_BUCKET', version: 1, capacity: 20, refillMilliPerSecond: 1 };
const log: Policy = { algorithm: 'SLIDING_LOG', version: 1, capacity: 20, windowMs: 60_000 };
const counter: Policy = { algorithm: 'SLIDING_COUNTER', version: 1, capacity: 20, windowMs: 60_000 };
beforeAll(async () => {
  await Promise.all([redis.connect(), second.connect()]);
  expect(await redis.ping()).toBe('PONG');
  expect(await second.ping()).toBe('PONG');
});
afterAll(async () => {
  try { if (redis.status === 'ready') for (const identity of identities) await redis.del(...quotaKeys(identity)); }
  finally { redis.disconnect(); second.disconnect(); }
});
describe('real Redis Lua correctness (two independent clients)', () => {
  it.each([token, log])('atomically admits exactly the quota under concurrent $algorithm load', async (policy) => {
    const id = fresh();
    const results = await Promise.all(Array.from({ length: 100 }, (_, i) => (i % 2 ? a : b).consume(id, policy)));
    expect(results.filter(d => d.allowed)).toHaveLength(20);
    expect(results.filter(d => !d.allowed)).toHaveLength(80);
    expect(results.filter(d => !d.allowed).every(d => d.retryAfterMs > 0)).toBe(true);
  });
  it('enforces weighted costs and refills at integer-scaled rates', async () => {
    const id = fresh();
    const policy = { ...token, capacity: 10, refillMilliPerSecond: 1000 };
    expect(await a.consume(id, policy, 7)).toMatchObject({ allowed: true, remaining: 3 });
    expect(await b.consume(id, policy, 4)).toMatchObject({ allowed: false });
    const key = quotaKeys(id)[0];
    await redis.hset(key, { tokens: '0', last: (await nowMs()) - 2000 });
    expect(await a.consume(id, policy, 2)).toMatchObject({ allowed: true });
    expect(await redis.pttl(key)).toBeGreaterThan(0);
  });
  it('clamps backwards-clock state without manufacturing tokens', async () => {
    const id = fresh();
    await a.consume(id, token, 20);
    const future = (await nowMs()) + 5000;
    await redis.hset(quotaKeys(id)[0], { last: future });
    const result = await b.consume(id, token);
    expect(result).toMatchObject({ allowed: false, remaining: 0, evaluatedAtMs: future });
    expect(result.retryAfterMs).toBeGreaterThan(1_000_000);
  });
  it('does not merge same-ms log entries and rejects duplicate active IDs', async () => {
    const id = fresh();
    await a.consume(id, log, 1, 'unique-a');
    await expect(b.consume(id, log, 1, 'unique-a')).rejects.toThrow('LIMITGATE_DUPLICATE_REQUEST');
    await Promise.all(['unique-b', 'unique-c', 'unique-d'].map(requestId => a.consume(id, log, 1, requestId)));
    expect(await redis.zcard(quotaKeys(id)[1])).toBe(4);
  });
  it('removes entries at the exclusive rolling-window boundary', async () => {
    const id = fresh();
    const policy = { ...log, capacity: 1 };
    await a.consume(id, policy);
    const [key, events] = quotaKeys(id);
    const now = await nowMs();
    const member = (await redis.zrange(events, 0, 0))[0]!;
    await redis.zadd(events, now - policy.windowMs, member);
    await redis.hset(key, 'last', now);
    expect(await b.consume(id, policy)).toMatchObject({ allowed: true, remaining: 0 });
    expect(await redis.zcard(events)).toBe(1);
  });
  it('expires inactive log state and events together', async () => {
    const id = fresh();
    await a.consume(id, { ...log, capacity: 1, windowMs: 100 });
    const keys = quotaKeys(id);
    expect(await redis.pttl(keys[0])).toBeGreaterThan(0);
    expect(await redis.pttl(keys[1])).toBeGreaterThan(0);
    for (let i = 0; i < 30 && await redis.exists(...keys); i++) await delay(100);
    expect(await redis.exists(...keys)).toBe(0);
  }, 6_000);
  it('enforces weighted counter quota and labels approximation', async () => {
    const id = fresh();
    // Long window plus low number of operations avoids accidental rollover; even rollover cannot admit this cost immediately.
    const policy = { ...counter, windowMs: 86_400_000 };
    expect(await a.consume(id, policy, 15)).toMatchObject({ allowed: true, accuracy: 'approximate', remaining: 5 });
    expect(await b.consume(id, policy, 6)).toMatchObject({ allowed: false, accuracy: 'approximate' });
  });
  it('rotates previous and current counter windows using Redis time', async () => {
    const id = fresh();
    await a.consume(id, counter);
    const key = quotaKeys(id)[0];
    const now = await nowMs();
    const index = Math.floor(now / counter.windowMs);
    await redis.hset(key, { index: index - 2, current: 20, previous: 20, last: now - 2 * counter.windowMs });
    expect(await b.consume(id, counter, 20)).toMatchObject({ allowed: true, remaining: 0 });
  });
  it('matches the previous-bucket weighted estimate and retry math', async () => {
    const id = fresh();
    const policy = { ...counter, windowMs: 86_400_000 };
    await a.consume(id, policy);
    const key = quotaKeys(id)[0];
    const now = await nowMs();
    const index = Math.floor(now / policy.windowMs);
    await redis.hset(key, { index, current: 0, previous: 20, last: now });
    const decision = await b.consume(id, policy, 20);
    expect(decision.allowed).toBe(false);
    const phase = decision.evaluatedAtMs % policy.windowMs;
    expect(decision.retryAfterMs).toBe(policy.windowMs - phase);
  });
  it('isolates tenants with identical policy IDs', async () => {
    const first = fresh('same-policy'); const other = fresh('same-policy');
    await a.consume(first, token, 20);
    expect(await a.consume(first, token)).toMatchObject({ allowed: false });
    expect(await b.consume(other, token, 20)).toMatchObject({ allowed: true });
  });
  it('rejects incompatible configuration without resetting active state', async () => {
    const id = fresh();
    await a.consume(id, token, 20);
    await expect(b.consume(id, { ...token, version: 2 })).rejects.toThrow('LIMITGATE_POLICY_MISMATCH');
    await expect(b.consume(id, { ...token, capacity: 100 })).rejects.toThrow('LIMITGATE_POLICY_MISMATCH');
    await expect(b.consume(id, log)).rejects.toThrow('LIMITGATE_POLICY_MISMATCH');
    expect(await a.consume(id, token)).toMatchObject({ allowed: false });
  });
});
