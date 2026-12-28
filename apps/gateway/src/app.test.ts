import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import type { Readiness } from '@limitgate/shared';
import { createApp } from './app.js';

async function request(path: string, readiness: Readiness) {
  const server = createApp(async () => readiness).listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`);
    return { status: response.status, body: await response.json(), poweredBy: response.headers.get('x-powered-by') };
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    });
  }
}

const ready: Readiness = { status: 'ready', postgres: 'up', redis: 'up' };
const degraded: Readiness = { status: 'not_ready', postgres: 'up', redis: 'down' };
describe('Milestone 1 foundation HTTP contract (injected dependency status)', () => {
  it('reports process liveness', async () => {
    const response = await request('/health/live', degraded);
    expect(response).toEqual({ status: 200, body: { status: 'alive' }, poweredBy: null });
  });
  it('reports both dependencies ready', async () => {
    expect(await request('/health/ready', ready)).toMatchObject({ status: 200, body: {...ready,instanceMode:'local'} });
  });
  it('returns 503 when Redis is unavailable', async () => {
    expect(await request('/health/ready', degraded)).toMatchObject({ status: 503, body: {...degraded,instanceMode:'local'} });
  });
  it('rejects unknown paths without forwarding traffic', async () => {
    expect(await request('/proxy?url=http://example.test', ready)).toMatchObject({ status: 404, body: { error: 'NOT_FOUND' } });
  });
});
