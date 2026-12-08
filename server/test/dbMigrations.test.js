import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.DB_PATH = ':memory:';
const { openDatabase } = await import('../src/db/index.js');

test('upgrades the legacy message deletion table without losing tombstones', (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'messaging-app-migration-'));
  const filename = path.join(directory, 'legacy.db');
  const legacyDb = new Database(filename);
  legacyDb.pragma('foreign_keys = ON');
  legacyDb.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      uuid TEXT NOT NULL UNIQUE,
      sender_id INTEGER NOT NULL REFERENCES users(id),
      recipient_id INTEGER REFERENCES users(id),
      group_id INTEGER,
      body TEXT NOT NULL,
      sent_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      CHECK ((recipient_id IS NULL) <> (group_id IS NULL))
    );
    CREATE TABLE message_deletions (
      message_seq INTEGER PRIMARY KEY REFERENCES messages(seq) ON DELETE CASCADE,
      deleted_by INTEGER NOT NULL REFERENCES users(id),
      deleted_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO users (username, password_hash) VALUES ('migration-test', 'hash');
    INSERT INTO messages (uuid, sender_id, recipient_id, body, sent_at)
    VALUES ('legacy-deleted', 1, 1, '', '2026-12-01T00:00:00.000Z');
    INSERT INTO messages (uuid, sender_id, recipient_id, body, sent_at)
    VALUES ('new-deleted', 1, 1, '', '2026-12-01T00:00:01.000Z');
    INSERT INTO message_deletions (message_seq, deleted_by, deleted_at)
    VALUES (1, 1, '2026-12-01 00:00:00');
  `);
  legacyDb.close();

  const db = openDatabase(filename);
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const columns = db.pragma('table_info(message_deletions)');
  assert.equal(columns.find(({ name }) => name === 'id')?.pk, 1);
  assert.deepEqual(
    db.prepare('SELECT id, message_seq, deleted_by, deleted_at FROM message_deletions').all(),
    [{ id: 1, message_seq: 1, deleted_by: 1, deleted_at: '2026-12-01 00:00:00' }],
  );
  db.prepare(`
    INSERT INTO message_deletions (message_seq, deleted_by)
    VALUES (2, 1)
  `).run();
  assert.equal(
    db.prepare('SELECT id FROM message_deletions WHERE message_seq = 2').get().id,
    2,
  );
  assert.deepEqual(db.pragma('foreign_key_check'), []);
});
