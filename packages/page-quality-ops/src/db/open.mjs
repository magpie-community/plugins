import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

import { migrate } from './migrate.mjs';

export function withWrite(db, operation) {
  return db.transaction(() => {
    const result = operation();
    if (result && typeof result.then === 'function') throw Error('async_db_transaction');
    return result;
  }).immediate();
}

export function openStore(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), {recursive:true, mode:0o700});
  const db = new Database(path, {create:true, strict:true});
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000');
    migrate(db,path);
    db.exec(`CREATE TABLE IF NOT EXISTS recovery_checks(account_key TEXT PRIMARY KEY REFERENCES accounts(account_key) ON DELETE CASCADE,
      failed_at INTEGER NOT NULL, checked_at INTEGER) STRICT;
      INSERT INTO recovery_checks(account_key,failed_at)
      SELECT h.account_key,coalesce((SELECT max(finished_at) FROM history WHERE account_key=h.account_key AND category='fail' AND mode<>'html' AND finished_at>=h.since_at),h.since_at)
      FROM holds h WHERE h.reason='quality' AND NOT EXISTS (SELECT 1 FROM recovery_checks c WHERE c.account_key=h.account_key);
      INSERT OR IGNORE INTO recovery_checks(account_key,failed_at)
      SELECT account_key,since_at FROM holds WHERE reason='baseline';`);
    db.exec('CREATE INDEX IF NOT EXISTS jobs_by_request ON jobs(request_id)');
    db.exec("CREATE INDEX IF NOT EXISTS quality_jobs_completed ON jobs(account_key,finished_at DESC) WHERE mode='quality' AND state='done'");
    db.exec("CREATE INDEX IF NOT EXISTS recovery_jobs_pending ON jobs(dedupe_key) WHERE state IN ('queued','running') AND dedupe_key GLOB 'recovery:*'");
    db.exec('CREATE TABLE IF NOT EXISTS retired_provider_rules(account_key TEXT PRIMARY KEY REFERENCES accounts(account_key)) STRICT');
    db.exec(`CREATE TABLE IF NOT EXISTS resting_events(account_key TEXT NOT NULL REFERENCES accounts(account_key) ON DELETE CASCADE,
      channel TEXT NOT NULL CHECK(channel IN ('direct','bps')),rule_rev INTEGER NOT NULL,policy_rev INTEGER NOT NULL,
      PRIMARY KEY(account_key,channel)) STRICT`);
    if (!db.query('SELECT config_rev, policy_rev FROM app_state WHERE singleton=1').get()) throw Error('invalid_schema');
    if (path !== ':memory:') db.exec('PRAGMA journal_mode=WAL');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
