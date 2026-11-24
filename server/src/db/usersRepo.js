import { db } from './index.js';

const createUserStatement = db.prepare(`
  INSERT INTO users (username, password_hash)
  VALUES (?, ?)
`);

const findByUsernameStatement = db.prepare(`
  SELECT id, username, password_hash, created_at
  FROM users
  WHERE username = ?
`);

const findByIdStatement = db.prepare(`
  SELECT id, username, created_at
  FROM users
  WHERE id = ?
`);

const listAllStatement = db.prepare(`
  SELECT id, username
  FROM users
  WHERE id != ?
  ORDER BY username COLLATE NOCASE, id
`);

export function createUser(username, passwordHash) {
  const result = createUserStatement.run(username, passwordHash);
  return findByIdStatement.get(Number(result.lastInsertRowid));
}

export function findByUsername(username) {
  return findByUsernameStatement.get(username) ?? null;
}

export function findById(id) {
  return findByIdStatement.get(id) ?? null;
}

export function listAll(excludeUserId = -1) {
  return listAllStatement.all(excludeUserId);
}