import type { RedisOptions } from 'ioredis';

/** Production transport behavior, also used by the real TCP-outage integration test. */
export const redisClientOptions: RedisOptions = {
  lazyConnect: true,
  connectTimeout: 1500,
  commandTimeout: 1500,
  retryStrategy: attempt => Math.min(5000, 250 * 2 ** Math.min(attempt - 1, 5)),
  enableOfflineQueue: false,
  autoResendUnfulfilledCommands: false,
  maxRetriesPerRequest: 0,
};
