import { describe, it, expect, vi } from 'vitest';
import { connectDb } from '../../db/index.js';
import type { Db, DbFactory } from '../../db/types.js';

// A minimal in-memory stub that satisfies the Db interface.
function makeStubDb(): Db {
  return {
    prepare: vi.fn().mockReturnValue({
      get: vi.fn(),
      all: vi.fn().mockReturnValue([]),
      run: vi.fn().mockReturnValue({ changes: 0 }),
    }),
    exec: vi.fn(),
    transaction: vi.fn().mockImplementation((fn) => fn),
    pragma: vi.fn(),
  };
}

describe('connectDb — factory injection', () => {
  it('calls the injected factory instead of opening a filesystem path', () => {
    const stub = makeStubDb();
    const factory: DbFactory = vi.fn().mockReturnValue(stub);

    const result = connectDb('/fake/non-existent/path.db', { factory, ensureDir: false });

    expect(factory).toHaveBeenCalledWith('/fake/non-existent/path.db');
    expect(result).toBe(stub);
  });

  it('does not touch the filesystem when an in-memory stub factory is supplied', () => {
    const stub = makeStubDb();
    const factory: DbFactory = () => stub;

    // ensureDir: false skips mkdirSync so the fake path never hits the filesystem.
    expect(() => connectDb('/definitely/does/not/exist/db.sqlite', { factory, ensureDir: false })).not.toThrow();
  });

  it('retries the WAL flip when another boot holds the lock', () => {
    const stub = makeStubDb();
    const busy = Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });
    let walAttempts = 0;
    stub.pragma = vi.fn((source: string) => {
      if (source !== 'journal_mode = WAL') return undefined;
      walAttempts += 1;
      if (walAttempts === 1) throw busy;
      return 'wal';
    }) as Db['pragma'];

    // Two processes booting on the same fresh database race here, and SQLite
    // reports the failed lock upgrade as SQLITE_BUSY without waiting on
    // busy_timeout: the boot must retry instead of crashing.
    expect(() => connectDb('/fake/racing.db', { factory: () => stub, ensureDir: false })).not.toThrow();
    expect(walAttempts).toBe(2);
  });

  it('still fails boot when the WAL flip fails for a non-lock reason', () => {
    const stub = makeStubDb();
    stub.pragma = vi.fn((source: string) => {
      if (source === 'journal_mode = WAL') throw new Error('disk I/O error');
      return undefined;
    }) as Db['pragma'];

    expect(() => connectDb('/fake/broken.db', { factory: () => stub, ensureDir: false })).toThrow('disk I/O error');
    expect(stub.pragma).toHaveBeenCalledTimes(1);
  });
});
