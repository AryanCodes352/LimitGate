export const ALGORITHMS = ['TOKEN_BUCKET', 'SLIDING_LOG', 'SLIDING_COUNTER'] as const;
export type Algorithm = typeof ALGORITHMS[number];
export type DependencyStatus = 'up' | 'down';
export interface Readiness { status: 'ready' | 'not_ready'; postgres: DependencyStatus; redis: DependencyStatus }
export function port(value: string | undefined, fallback: number): number {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error('Invalid port');
  return n;
}
