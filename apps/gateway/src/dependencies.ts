import { Redis } from 'ioredis';
import { createDatabase } from '@limitgate/database';
import type { Readiness } from '@limitgate/shared';
import { ControlStore } from './control/store.js';
import { HierarchicalLimiter } from './rate-limiter/hierarchical.js';
import { BoundedFallback, ResilientLimiter } from './resilience/fallback.js';
import { Observability } from './resilience/metrics.js';
import { UpstreamGuard } from './resilience/upstream.js';
import { redisClientOptions } from './resilience/redis-options.js';
import type { loadConfig } from './config.js';
export function dependencies(config: ReturnType<typeof loadConfig>) {
  const database = createDatabase(config.databaseUrl);
  const redis = new Redis(config.redisUrl, redisClientOptions);
  redis.on('error', () => undefined); // Transition events are emitted by the resilient decision path, not each reconnect attempt.
  async function connect() { const connecting=redis.connect();await Promise.allSettled([database.$connect(),Promise.race([connecting,new Promise<void>(resolve=>setTimeout(resolve,1800))])]); }
  async function readiness(): Promise<Readiness> {
    const [db, cache] = await Promise.allSettled([database.$queryRaw`SELECT 1`, redis.status === 'ready' ? redis.ping() : Promise.reject(new Error('not connected'))]);
    const postgres = db.status === 'fulfilled' ? 'up' : 'down';
    const redisStatus = cache.status === 'fulfilled' && cache.value === 'PONG' ? 'up' : 'down';
    return { status: postgres === 'up' && redisStatus === 'up' ? 'ready' : 'not_ready', postgres, redis: redisStatus };
  }
  async function close() { redis.disconnect(); await database.$disconnect(); }
  const metrics=new Observability();
  const limiter=new ResilientLimiter(new HierarchicalLimiter(redis),new BoundedFallback(config.fallbackEntries,config.fallbackBurst),metrics);
  const guard=new UpstreamGuard(config.origins,metrics,config.globalLimit,config.upstreamLimit,config.circuitThreshold,config.circuitResetMs);
  const control={store:new ControlStore(database,config.origins),limiter,metrics,guard,limitState:()=>limiter.snapshot(),...(config.adminToken?{adminToken:config.adminToken}:{})};
  return { connect, readiness, close, control };
}
