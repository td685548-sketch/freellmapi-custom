import { getDb } from '../db/index.js';
import type { RequestAnalytics, UserAnalytics, UserAnalyticsDay } from '@freellmapi/shared/user-analytics.js';

// Per-account analytics over `requests.user_id` (set for traffic that arrived with
// a personal `sk-flm-…` key). Raw rows follow the analytics retention, so this reads
// the window the instance still keeps; `retainedSince` says where it begins.

export const DEFAULT_ANALYTICS_DAYS = 30;
export const MAX_ANALYTICS_DAYS = 90;
const DAY_MS = 86_400_000;
const MODEL_LIMIT = 10;

// Daily rows are bucketed in a calendar zone, not UTC. A request stored as
// 2026-12-13T18:30Z is 01:30 on the 14th in Ho Chi Minh City, and the chart has
// to say so. ANALYTICS_TIMEZONE pins the zone (IANA name); without it the host
// zone wins, so a local install shows local days and a UTC container is
// unchanged.
export function resolveAnalyticsTimeZone(): string {
  const pinned = process.env.ANALYTICS_TIMEZONE?.trim();
  if (pinned) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: pinned });
      return pinned;
    } catch {
      // fall through to the host zone
    }
  }
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function dayFormatter(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
}

function dayOf(ms: number, fmt: Intl.DateTimeFormat): string {
  let year = '';
  let month = '';
  let day = '';
  for (const part of fmt.formatToParts(new Date(ms))) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
  }
  return `${year}-${month}-${day}`;
}

export function clampAnalyticsDays(raw: unknown): number {
  const n = typeof raw === 'string' ? Number.parseInt(raw, 10) : typeof raw === 'number' ? Math.trunc(raw) : NaN;
  if (!Number.isFinite(n)) return DEFAULT_ANALYTICS_DAYS;
  return Math.min(MAX_ANALYTICS_DAYS, Math.max(1, n));
}

// The same 'YYYY-MM-DD HH:MM:SS' UTC text logRequest writes, so range filters compare as strings.
function sqlTime(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

// The attribution columns analytics can group by. A closed set: the name is spliced into SQL.
type OwnerColumn = 'user_id' | 'profile_id';

export function getRequestAnalytics(
  column: OwnerColumn,
  ownerId: number,
  days: number,
  now: number = Date.now(),
  timeZone: string = resolveAnalyticsTimeZone(),
): RequestAnalytics {
  const db = getDb();
  const since = sqlTime(now - days * DAY_MS);

  const t = db.prepare(`
    SELECT
      COUNT(*) AS requests,
      COALESCE(SUM(status = 'success'), 0) AS success,
      COALESCE(SUM(status = 'error'), 0) AS errors,
      COALESCE(SUM(status = 'canceled'), 0) AS canceled,
      COALESCE(SUM(CASE WHEN status = 'success' THEN input_tokens ELSE 0 END), 0) AS inputTokens,
      COALESCE(SUM(CASE WHEN status = 'success' THEN output_tokens ELSE 0 END), 0) AS outputTokens,
      AVG(CASE WHEN status = 'success' THEN latency_ms END) AS avgLatencyMs,
      MAX(created_at) AS lastRequestAt
    FROM requests WHERE ${column} = ? AND created_at >= ?
  `).get(ownerId, since) as {
    requests: number; success: number; errors: number; canceled: number;
    inputTokens: number; outputTokens: number; avgLatencyMs: number | null; lastRequestAt: string | null;
  };

  // Bucket by UTC hour, then fold into local days in JS: SQLite has no IANA
  // zone support, and a fixed offset would be wrong for DST zones.
  const hourRows = db.prepare(`
    SELECT substr(created_at, 1, 13) AS hour,
           COUNT(*) AS requests,
           COALESCE(SUM(status = 'error'), 0) AS errors,
           COALESCE(SUM(CASE WHEN status = 'success' THEN input_tokens + output_tokens ELSE 0 END), 0) AS tokens
    FROM requests WHERE ${column} = ? AND created_at >= ?
    GROUP BY hour
  `).all(ownerId, since) as Array<{ hour: string; requests: number; errors: number; tokens: number }>;

  const fmt = dayFormatter(timeZone);
  const byDate = new Map<string, UserAnalyticsDay>();
  for (const row of hourRows) {
    const date = dayOf(Date.parse(`${row.hour.replace(' ', 'T')}:00:00Z`), fmt);
    const agg = byDate.get(date);
    if (agg) {
      agg.requests += row.requests;
      agg.errors += row.errors;
      agg.tokens += row.tokens;
    } else {
      byDate.set(date, { date, requests: row.requests, errors: row.errors, tokens: row.tokens });
    }
  }

  const daily: UserAnalyticsDay[] = [];
  const seen = new Set<string>();
  for (let i = days - 1; i >= 0; i--) {
    const date = dayOf(now - i * DAY_MS, fmt);
    if (seen.has(date)) continue;
    seen.add(date);
    daily.push(byDate.get(date) ?? { date, requests: 0, errors: 0, tokens: 0 });
  }

  const models = db.prepare(`
    SELECT platform, model_id AS modelId,
           COUNT(*) AS requests,
           COALESCE(SUM(status = 'error'), 0) AS errors,
           COALESCE(SUM(CASE WHEN status = 'success' THEN input_tokens + output_tokens ELSE 0 END), 0) AS tokens
    FROM requests WHERE ${column} = ? AND created_at >= ?
    GROUP BY platform, model_id
    ORDER BY requests DESC, tokens DESC
    LIMIT ?
  `).all(ownerId, since, MODEL_LIMIT) as UserAnalytics['models'];

  const first = db.prepare(`SELECT MIN(created_at) AS first FROM requests WHERE ${column} = ?`)
    .get(ownerId) as { first: string | null };

  return {
    days,
    since,
    totals: {
      requests: t.requests,
      success: t.success,
      errors: t.errors,
      canceled: t.canceled,
      inputTokens: t.inputTokens,
      outputTokens: t.outputTokens,
      avgLatencyMs: t.avgLatencyMs == null ? null : Math.round(t.avgLatencyMs),
      lastRequestAt: t.lastRequestAt,
    },
    daily,
    models,
    retainedSince: first.first,
  };
}

export function getUserAnalytics(userId: number, email: string, days: number, now: number = Date.now()): UserAnalytics {
  return { userId, email, ...getRequestAnalytics('user_id', userId, days, now) };
}
