import Database from 'better-sqlite3';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';

const schemaPath = fileURLToPath(new URL('./schema.sql', import.meta.url));

function migrateLegacyMessageDeletions(database) {
  const columns = database.pragma('table_info(message_deletions)');
  if (columns.some(({ name }) => name === 'id')) return;

  const columnNames = new Set(columns.map(({ name }) => name));
  for (const requiredColumn of ['message_seq', 'deleted_by', 'deleted_at']) {
    if (!columnNames.has(requiredColumn)) {
      throw new Error(`Cannot migrate message_deletions: missing ${requiredColumn} column`);
    }
  }

  const migrate = database.transaction(() => {
    database.exec(`
      CREATE TABLE message_deletions_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        message_seq INTEGER NOT NULL UNIQUE REFERENCES messages(seq) ON DELETE CASCADE,
        deleted_by INTEGER NOT NULL REFERENCES users(id),
        deleted_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO message_deletions_new (message_seq, deleted_by, deleted_at)
      SELECT message_seq, deleted_by, deleted_at
      FROM message_deletions
      ORDER BY message_seq;
      DROP TABLE message_deletions;
      ALTER TABLE message_deletions_new RENAME TO message_deletions;
    `);
  });
  migrate();
}

export function openDatabase(filename = config.databasePath) {
  if (filename !== ':memory:') {
    mkdirSync(path.dirname(filename), { recursive: true });
  }

  const database = new Database(filename);
  database.pragma('journal_mode = WAL');
  database.pragma('foreign_keys = ON');
  database.exec(readFileSync(schemaPath, 'utf8'));
  migrateLegacyMessageDeletions(database);
  return database;
}

export const db = openDatabase();