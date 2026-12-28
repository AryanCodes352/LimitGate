import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Redis } from 'ioredis';
import type { Algorithm } from '@limitgate/shared';
import { parseDecision, quotaKeys, validatePolicy, type Decision, type Policy, type QuotaIdentity } from './types.js';
const common = readFileSync(new URL('./scripts/common.lua', import.meta.url), 'utf8');
const files: Record<Algorithm, string> = {
  TOKEN_BUCKET: 'token-bucket.lua', SLIDING_LOG: 'sliding-window-log.lua', SLIDING_COUNTER: 'sliding-window-counter.lua',
};
function scriptFor(algorithm: Algorithm) {
  const source = `local algorithm = '${algorithm}'\n${common}\n${readFileSync(new URL(`./scripts/${files[algorithm]}`, import.meta.url), 'utf8')}`;
  return { source, sha: createHash('sha1').update(source).digest('hex') };
}
const scripts = { TOKEN_BUCKET: scriptFor('TOKEN_BUCKET'), SLIDING_LOG: scriptFor('SLIDING_LOG'), SLIDING_COUNTER: scriptFor('SLIDING_COUNTER') };
/** Single-policy atomic evaluator. Hierarchical multi-policy admission is deliberately deferred. */
export class RedisLimiter {
  constructor(private readonly redis: Pick<Redis, 'evalsha' | 'eval'>) {}
  async consume(identity: QuotaIdentity, policy: Policy, cost = 1, requestId: string = randomUUID()): Promise<Decision> {
    validatePolicy(policy, cost);
    if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(requestId)) throw new RangeError('Invalid request ID');
    const allKeys = quotaKeys(identity);
    const keys = policy.algorithm === 'SLIDING_LOG' ? [...allKeys] : [allKeys[0]];
    const parameter = policy.algorithm === 'TOKEN_BUCKET' ? policy.refillMilliPerSecond : policy.windowMs;
    const args = [...keys, policy.version, policy.capacity, parameter, cost, requestId];
    const script = scripts[policy.algorithm];
    let raw: unknown;
    try {
      raw = await this.redis.evalsha(script.sha, keys.length, ...args);
    } catch (error) {
      // NOSCRIPT guarantees this attempt did not execute. Never replay a timeout/connection error.
      if (!(error instanceof Error) || !/^NOSCRIPT(?: |$)/.test(error.message)) throw error;
      raw = await this.redis.eval(script.source, keys.length, ...args);
    }
    return parseDecision(raw, policy);
  }
}
