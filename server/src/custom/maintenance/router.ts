import fs from 'node:fs';
import { Router } from 'express';
import { getDb } from '../../db/index.js';
import { isTursoDatabase } from '../../db/turso.js';
import type { Db } from '../../db/types.js';
import {
  getDecisionLogRetentionConfig,
  getQuotaObservationRetentionConfig,
  getRequestAnalyticsRetentionConfig,
  getSearchLogRetentionConfig,
  getServerLogRetentionConfig,
} from '../../services/request-retention.js';

/**
 * GET /api/maintenance/storage — what the database is actually holding.
 *
 * services/request-retention.ts prunes eight logs on a 60s tick, but nothing
 * reports the result: an install whose prune stopped running (wrong env var,
 * table never created, a battery of rows the count bound keeps) looks exactly
 * like one that is fine until the disk fills. This route answers "how big is
 * the file, which tables dominate, how old is the oldest request, and which
 * retention knobs are in effect" without shell access to the host.
 *
 * Read-only, admin-only (manage_settings), no-store. Every probe is guarded:
 * a missing table or a remote (Turso) pragma failure reports `null` for that
 * field instead of failing the whole answer.
 */

const COUNTED_TABLES = [
  'requests',
  'request_attempts',
  'request_hourly',
  'sessions',
  'server_logs',
  'search_requests',
  'decision_requests',
] as const;

export interface StorageFile {
  path: string;
  bytes: number;
  wal_bytes: number | null;
  shm_bytes: number | null;
}

export interface StoragePages {
  page_size: number | null;
  page_count: number | null;
  freelist_count: number | null;
  /** page_size × freelist_count: bytes already freed by deletes but still in the file. */
  free_bytes: number | null;
}

export interface StorageSnapshot {
  backend: 'sqlite' | 'turso';
  file: StorageFile | null;
  pages: StoragePages | null;
  tables: Array<{ name: string; rows: number | null }>;
  requests: { oldest: string | null; newest: string | null };
  retention: {
    requests: { retentionDays: number; maxRows: number };
    server_logs: { retentionDays: number; maxRows: number };
    search_logs: { retentionDays: number; maxRows: number };
    decision_logs: { retentionDays: number; maxRows: number };
    quota_observations: { retentionDays: number; maxRows: number };
  };
}

function fileStat(path: string, suffix: string): number | null {
  try {
    return fs.statSync(path + suffix).size;
  } catch {
    return null;
  }
}

function readFile(db: Db): StorageFile | null {
  // Turso connections deliberately expose no local filename (db/turso.ts).
  const path = db.name;
  if (!path || path === ':memory:' || db.memory) return null;
  const bytes = fileStat(path, '');
  if (bytes === null) return null;
  return {
    path,
    bytes,
    wal_bytes: fileStat(path, '-wal'),
    shm_bytes: fileStat(path, '-shm'),
  };
}

function pragmaNumber(db: Db, name: string): number | null {
  try {
    const rows = db.pragma(name) as Array<Record<string, unknown>> | undefined;
    const value = rows?.[0]?.[name];
    return typeof value === 'number' ? value : null;
  } catch {
    return null;
  }
}

function readPages(db: Db): StoragePages | null {
  const pageSize = pragmaNumber(db, 'page_size');
  const pageCount = pragmaNumber(db, 'page_count');
  if (pageSize === null && pageCount === null) return null;
  const freelist = pragmaNumber(db, 'freelist_count');
  return {
    page_size: pageSize,
    page_count: pageCount,
    freelist_count: freelist,
    free_bytes: pageSize !== null && freelist !== null ? pageSize * freelist : null,
  };
}

function countRows(db: Db, table: string): number | null {
  try {
    const row = db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c?: unknown } | undefined;
    return typeof row?.c === 'number' ? row.c : null;
  } catch {
    return null; // table absent, or the remote driver refused the read
  }
}

function readRequestWindow(db: Db): { oldest: string | null; newest: string | null } {
  try {
    const oldest = db.prepare('SELECT created_at FROM requests ORDER BY id ASC LIMIT 1').get() as
      | { created_at?: unknown }
      | undefined;
    const newest = db.prepare('SELECT created_at FROM requests ORDER BY id DESC LIMIT 1').get() as
      | { created_at?: unknown }
      | undefined;
    return {
      oldest: typeof oldest?.created_at === 'string' ? oldest.created_at : null,
      newest: typeof newest?.created_at === 'string' ? newest.created_at : null,
    };
  } catch {
    return { oldest: null, newest: null };
  }
}

export function storageSnapshot(db: Db = getDb()): StorageSnapshot {
  return {
    backend: isTursoDatabase(db) ? 'turso' : 'sqlite',
    file: readFile(db),
    pages: readPages(db),
    tables: COUNTED_TABLES.map(name => ({ name, rows: countRows(db, name) })),
    requests: readRequestWindow(db),
    retention: {
      requests: getRequestAnalyticsRetentionConfig(),
      server_logs: getServerLogRetentionConfig(),
      search_logs: getSearchLogRetentionConfig(),
      decision_logs: getDecisionLogRetentionConfig(),
      quota_observations: getQuotaObservationRetentionConfig(),
    },
  };
}

export const maintenanceRouter = Router();

maintenanceRouter.get('/storage', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(storageSnapshot());
});
