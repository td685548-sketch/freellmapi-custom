import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app.js';
import { getDb, initDb } from '../../db/index.js';
import { createSession, createUser } from '../../services/auth.js';
import { PERMISSION_GATES, WRITE_METHODS } from '../../custom/register.js';
import { dashboardSessionHeaders } from '../helpers/auth.js';

// Two invariants, both about surfaces rather than internals:
//
// 1. PERMISSION_GATES is the only thing that turns the permission model into
//    enforcement on /api/*. Nothing else consumes the list, so a merge that
//    deletes an entry still boots and serves traffic while a member quietly
//    regains access. The frozen copy below makes that merge fail here.
// 2. The gates must reject a real member account — one created through the
//    invite → register path, not a hand-built session — and must cut the
//    member's own sk-flm-… key off when they revoke it. Asserting the list
//    alone would not catch a gate that is installed with the wrong permission.

const FROZEN_GATES = [
  { path: '/api/keys', permission: 'manage_keys' },
  { path: '/api/client-profiles', permission: 'manage_settings' },
  { path: '/api/settings', permission: 'manage_settings' },
  { path: '/api/update', permission: 'manage_settings' },
  { path: '/api/backups', permission: 'manage_backups' },
  { path: ['/api/logs', '/api/analytics'], permission: 'view_logs' },
  { path: '/api/usage', permission: 'view_usage' },
  { path: '/api/health', permission: 'manage_keys' },
  { path: '/api/free-tier', permission: 'manage_keys' },
  { path: '/api/fallback/rate-limit-usage', permission: 'manage_keys' },
  { path: ['/api/fallback/token-usage', '/api/fallback/quota-forecast'], permission: 'view_logs' },
  { path: '/api/profiles', permission: 'manage_settings', methods: WRITE_METHODS },
  { path: '/api/models', permission: 'manage_settings', methods: WRITE_METHODS },
  { path: '/api/fallback', permission: 'manage_settings', methods: WRITE_METHODS },
  { path: '/api/cache', permission: 'manage_settings' },
  { path: '/api/compression', permission: 'manage_settings', methods: WRITE_METHODS },
  { path: '/api/savers', permission: 'manage_settings', methods: WRITE_METHODS },
  { path: '/api/premium', permission: 'manage_settings', methods: WRITE_METHODS },
  {
    path: ['/api/embeddings', '/api/media', '/api/search', '/api/decisions'],
    permission: 'manage_keys',
    methods: WRITE_METHODS,
  },
  { path: '/api/thruline', permission: 'manage_x_gateway' },
  { path: '/api/ai-platform', permission: 'manage_ai_platform' },
];

// The gated surfaces a signed-in member reaches for daily and must not get:
// logs/analytics, provider keys, invite management, user administration, audit.
const MEMBER_FORBIDDEN = [
  '/api/analytics/summary',
  '/api/logs',
  '/api/keys',
  '/api/invites',
  '/api/admin/users',
  '/api/audit',
];

let server: Server;
let base: string;

async function hit(
  path: string,
  method = 'GET',
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return {
    status: res.status,
    body: (await res.json().catch(() => null)) as Record<string, any> | null,
    cookies: res.headers.getSetCookie(),
  };
}

function cookieValue(cookies: string[], name: string): string | undefined {
  const found = cookies.find((c) => c.startsWith(`${name}=`));
  return found?.split(';')[0]!.slice(name.length + 1);
}

describe('custom surface contract', () => {
  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    const app = createApp();
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    getDb().close();
  });

  it('keeps PERMISSION_GATES frozen — shrinking it must fail a test, not ship', () => {
    expect([...WRITE_METHODS]).toEqual(['POST', 'PUT', 'PATCH', 'DELETE']);
    // JSON round-trip drops readonly modifiers so the comparison stays on data.
    expect(JSON.parse(JSON.stringify(PERMISSION_GATES))).toEqual(
      JSON.parse(JSON.stringify(FROZEN_GATES)),
    );
  });

  it('rejects a real invite-registered member on every gated surface, then honors key revocation', async () => {
    const admin = createUser('surface-admin@example.com', 'AdminPass123!');
    const adminHeaders = dashboardSessionHeaders(createSession(admin.userId));

    // Admin mints an invite through the API, not the service, so the route and
    // its manage_invites gate are part of the journey.
    const inviteRes = await hit('/api/invites', 'POST', { maxUses: 1 }, adminHeaders);
    expect(inviteRes.status).toBe(201);
    const inviteCode = inviteRes.body?.invite?.code as string;
    expect(typeof inviteCode).toBe('string');

    const reg = await hit('/api/auth/register', 'POST', {
      email: 'surface-member@example.com',
      password: 'MemberPass123!',
      inviteCode,
    });
    expect(reg.status).toBe(201);
    const apiKey = reg.body?.apiKey as string;
    expect(apiKey.startsWith('sk-flm-')).toBe(true);
    const memberToken = cookieValue(reg.cookies, 'flm_session');
    expect(typeof memberToken).toBe('string');
    const memberHeaders = dashboardSessionHeaders(memberToken!);

    // Signed in, not an admin: /api/user/session is the member's own surface.
    const session = await hit('/api/user/session', 'GET', undefined, memberHeaders);
    expect(session.status).toBe(200);
    expect(session.body?.role).toBe('member');

    for (const path of MEMBER_FORBIDDEN) {
      const res = await hit(path, 'GET', undefined, memberHeaders);
      expect(res.status, `${path} should be 403 for a member`).toBe(403);
      expect(res.body?.error?.type, `${path} should be forbidden`).toBe('forbidden');
    }

    // The member's own key authenticates /v1. Routing fails without provider
    // keys in this test DB; the assertion is that auth did not.
    const proxyCall = (key: string) =>
      hit('/v1/chat/completions', 'POST', {
        messages: [{ role: 'user', content: 'hello' }],
      }, { 'x-api-key': key });

    const accepted = await proxyCall(apiKey);
    expect(accepted.status).not.toBe(401);
    expect(accepted.body?.error?.code).not.toBe('invalid_api_key');

    // List is newest-first, so the first row is the key register just minted.
    const listed = await hit('/api/user/keys', 'GET', undefined, memberHeaders);
    expect(listed.status).toBe(200);
    const targetId = listed.body?.keys?.[0]?.id as number;
    const revoked = await hit(`/api/user/keys/${targetId}`, 'DELETE', undefined, memberHeaders);
    expect(revoked.status).toBe(200);

    const rejected = await proxyCall(apiKey);
    expect(rejected.status).toBe(401);
    expect(rejected.body?.error?.code).toBe('invalid_api_key');
  });
});
