import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app.js';
import { getDb, initDb } from '../../db/index.js';
import { createSession, createUser } from '../../services/auth.js';
import { dashboardSessionHeaders } from '../helpers/auth.js';

let server: Server;
let base: string;
let adminToken: string;
let memberToken: string;

async function hit(path: string, token?: string) {
  const res = await fetch(`${base}${path}`, {
    headers: token ? dashboardSessionHeaders(token) : {},
  });
  return {
    status: res.status,
    body: (await res.json().catch(() => null)) as Record<string, any> | null,
    cacheControl: res.headers.get('cache-control'),
  };
}

describe('GET /api/maintenance/storage', () => {
  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    // Pin the knobs this test asserts on; the defaults are also covered below.
    delete process.env.REQUEST_ANALYTICS_RETENTION_DAYS;
    delete process.env.REQUEST_ANALYTICS_MAX_ROWS;
    process.env.SERVER_LOGS_RETENTION_DAYS = '3';

    initDb(':memory:');
    const app = createApp();
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', () => resolve()));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    const admin = createUser('storage-admin@example.com', 'AdminPass123!');
    adminToken = createSession(admin.userId);
    const member = createUser('storage-member@example.com', 'MemberPass123!', 'member');
    memberToken = createSession(member.userId);
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    delete process.env.SERVER_LOGS_RETENTION_DAYS;
    getDb().close();
  });

  it('requires a dashboard session', async () => {
    expect((await hit('/api/maintenance/storage')).status).toBe(401);
  });

  it('is admin-only', async () => {
    const res = await hit('/api/maintenance/storage', memberToken);
    expect(res.status).toBe(403);
    expect(res.body?.error?.type).toBe('forbidden');
  });

  it('reports file, pages, table counts and the retention knobs in effect', async () => {
    const res = await hit('/api/maintenance/storage', adminToken);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.cacheControl).toBe('no-store');

    const body = res.body!;
    expect(body.backend).toBe('sqlite');
    // :memory: has no file backing, so the file block is null rather than zeros.
    expect(body.file).toBeNull();
    expect(body.pages.page_size).toBeGreaterThan(0);
    expect(body.pages.page_count).toBeGreaterThan(0);

    const tables = body.tables as Array<{ name: string; rows: number | null }>;
    expect(tables.map(t => t.name)).toContain('requests');
    expect(tables.find(t => t.name === 'request_hourly')).toBeDefined();

    expect(body.retention.requests).toEqual({ retentionDays: 90, maxRows: 100_000 });
    expect(body.retention.server_logs.retentionDays).toBe(3);
    expect(body.retention.search_logs.retentionDays).toBe(90);
  });

  it('counts real rows and reports the oldest/newest request', async () => {
    const db = getDb();
    db.prepare(
      "INSERT INTO requests (platform, model_id, status, created_at) VALUES ('test', 'm', 'success', '2026-01-01 00:00:00')",
    ).run();
    db.prepare(
      "INSERT INTO requests (platform, model_id, status, created_at) VALUES ('test', 'm', 'error', '2026-12-01 00:00:00')",
    ).run();

    const { status, body } = await hit('/api/maintenance/storage', adminToken);
    expect(status).toBe(200);

    const requests = (body!.tables as Array<{ name: string; rows: number | null }>)
      .find(t => t.name === 'requests');
    expect(requests?.rows).toBe(2);
    expect(body!.requests).toEqual({
      oldest: '2026-01-01 00:00:00',
      newest: '2026-12-01 00:00:00',
    });
  });
});
