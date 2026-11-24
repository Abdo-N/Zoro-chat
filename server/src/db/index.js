import Database from 'better-sqlite3';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';

const schemaPath = fileURLToPath(new URL('./schema.sql', import.meta.url));

export function openDatabase(filename = config.databasePath) {
  if (filename !== ':memory:') {
    mkdirSync(path.dirname(filename), { recursive: true });
  }

  const database = new Database(filename);
  database.pragma('journal_mode = WAL');
  database.pragma('foreign_keys = ON');
  database.exec(readFileSync(schemaPath, 'utf8'));
  return database;
}

export const db = openDatabase();