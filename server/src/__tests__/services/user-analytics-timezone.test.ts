import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import { getRequestAnalytics, resolveAnalyticsTimeZone } from '../../services/user-analytics.js';

const USER = 1;
const NOW = Date.parse('2026-12-14T02:00:00Z'); // 09:00 in Ho Chi Minh City

function insert(createdAt: string) {
  getDb().prepare(`
    INSERT INTO requests (platform, model_id, status, input_tokens, output_tokens, latency_ms, error, created_at, user_id)
    VALUES ('test', 'test-model', 'success', 1, 2, 3, NULL, ?, ?)
  `).run(createdAt, USER);
}

function dayCounts(daily: Array<{ date: string; requests: number }>): Array<[string, number]> {
  return daily.map(d => [d.date, d.requests] as [string, number]);
}

describe('user analytics day bucketing', () => {
  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    getDb().prepare('DELETE FROM requests').run();
    delete process.env.ANALYTICS_TIMEZONE;
  });

  afterEach(() => {
    delete process.env.ANALYTICS_TIMEZONE;
  });

  it('buckets by the requested zone, not by UTC', () => {
    insert('2026-12-13 18:30:00'); // 2026-12-14 01:30 in Ho Chi Minh City
    insert('2026-12-13 16:30:00'); // 2026-12-13 23:30 in Ho Chi Minh City

    const utc = getRequestAnalytics('user_id', USER, 3, NOW, 'UTC');
    expect(dayCounts(utc.daily)).toEqual([
      ['2026-12-12', 0],
      ['2026-12-13', 2],
      ['2026-12-14', 0],
    ]);

    const vn = getRequestAnalytics('user_id', USER, 3, NOW, 'Asia/Ho_Chi_Minh');
    expect(dayCounts(vn.daily)).toEqual([
      ['2026-12-12', 0],
      ['2026-12-13', 1],
      ['2026-12-14', 1],
    ]);
  });

  it('honours ANALYTICS_TIMEZONE when no zone is passed', () => {
    insert('2026-12-13 18:30:00');
    process.env.ANALYTICS_TIMEZONE = 'Asia/Ho_Chi_Minh';

    const vn = getRequestAnalytics('user_id', USER, 2, NOW);
    expect(vn.daily.find(d => d.date === '2026-12-14')?.requests).toBe(1);
    expect(vn.daily.find(d => d.date === '2026-12-13')?.requests).toBe(0);
  });

  it('falls back to the host zone for an invalid ANALYTICS_TIMEZONE', () => {
    const host = Intl.DateTimeFormat().resolvedOptions().timeZone;
    process.env.ANALYTICS_TIMEZONE = 'Not/AZone';

    expect(resolveAnalyticsTimeZone()).toBe(host);
  });
});
