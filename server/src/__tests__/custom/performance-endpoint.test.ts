import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../app.js';
import { initDb } from '../../db/index.js';
import { stopPerformanceMetrics } from '../../custom/performance/metrics.js';
import { dashboardSessionHeaders, mintDashboardToken } from '../helpers/auth.js';

// The metrics middleware is installed by createApp() and only records when the
// opt-in flag is set; this endpoint is what makes the recorded numbers
// reachable without scraping stdout.

async function call(app: Express, method: string, path: string, token?: string) {
  const server = app.listen(0, '127.0.0.1');
  if (!server.listening) await new Promise<void>(resolve => server.once('listening', () => resolve()));
  const addr = server.address() as { port: number };
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
    method,
    headers: token ? dashboardSessionHeaders(token) : {},
  });
  const data = await res.json().catch(() => null);
  server.close();
  return { status: res.status, body: data, cacheControl: res.headers.get('cache-control') };
}

describe('GET /api/analytics/performance', () => {
  let app: Express;
  let token: string;

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    process.env.CUSTOM_PERF_METRICS = '1';
    initDb(':memory:');
    app = createApp();
    token = mintDashboardToken();
  });

  afterAll(() => {
    stopPerformanceMetrics();
    delete process.env.CUSTOM_PERF_METRICS;
  });

  it('requires a dashboard session', async () => {
    const { status } = await call(app, 'GET', '/api/analytics/performance');
    expect(status).toBe(401);
  });

  it('reports the timings the middleware collected', async () => {
    await call(app, 'GET', '/api/ping');
    await call(app, 'GET', '/api/ping');

    const { status, body, cacheControl } = await call(app, 'GET', '/api/analytics/performance', token);
    expect(status, JSON.stringify(body)).toBe(200);
    expect(cacheControl).toBe('no-store');
    expect(body.enabled).toBe(true);
    expect(body.backend).toBe('sqlite');
    const ping = body.routes.find((r: { route: string }) => r.route === '/api/ping');
    expect(ping).toBeDefined();
    expect(ping.requests).toBeGreaterThanOrEqual(2);
    expect(ping.duration.p50_ms).toBeGreaterThan(0);
  });
});
