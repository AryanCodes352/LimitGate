import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['apps/gateway/src/rate-limiter/*.redis.ts'], fileParallelism: false, testTimeout: 10_000 } });
