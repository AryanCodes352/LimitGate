import { defineConfig } from 'vitest/config';
export default defineConfig({ test:{include:['apps/gateway/src/control/*.postgres.ts'],fileParallelism:false,testTimeout:15000} });
