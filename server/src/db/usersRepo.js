import { db } from './index.js';

const createUserStatement = db.prepare(`
  INSERT INTO users (username, password_hash)
  VALUES (?, ?)
`);

const findByUsernameStatement = db.prepare(`
  SELECT u.id, u.username, u.password_hash, u.created_at,
    CASE WHEN length(p.avatar_data) > 0 THEN p.avatar_version END AS avatar_version
  FROM users AS u
  LEFT JOIN user_profiles AS p ON p.user_id = u.id
  WHERE u.username = ?
`);

const findByIdStatement = db.prepare(`
  SELECT u.id, u.username, u.created_at,
    CASE WHEN length(p.avatar_data) > 0 THEN p.avatar_version END AS avatar_version
  FROM users AS u
  LEFT JOIN user_profiles AS p ON p.user_id = u.id
  WHERE u.id = ?
`);

const listAllStatement = db.prepare(`
  SELECT u.id, u.username,
    CASE WHEN length(p.avatar_data) > 0 THEN p.avatar_version END AS avatar_version
  FROM users AS u
  LEFT JOIN user_profiles AS p ON p.user_id = u.id
  WHERE u.id != ?
  ORDER BY u.username COLLATE NOCASE, u.id
`);

function addAvatarUrl(user) {
  if (!user) return null;
  const { avatar_version: avatarVersion, ...publicFields } = user;
  if (Number.isSafeInteger(avatarVersion)) {
    publicFields.avatar_url = `/api/users/${user.id}/avatar?v=${avatarVersion}`;
  }
  return publicFields;
}

export function createUser(username, passwordHash) {
  const result = createUserStatement.run(username, passwordHash);
  return findByIdStatement.get(Number(result.lastInsertRowid));
}

export function findByUsername(username) {
  return addAvatarUrl(findByUsernameStatement.get(username));
}

export function findById(id) {
  return addAvatarUrl(findByIdStatement.get(id));
}

export function listAll(excludeUserId = -1) {
  return listAllStatement.all(excludeUserId).map(addAvatarUrl);
}

export function getAvatarById(id) {
  return db.prepare(`
    SELECT avatar_mime_type AS mime_type, avatar_data AS data, avatar_version
    FROM user_profiles
    WHERE user_id = ? AND length(avatar_data) > 0
  `).get(id) ?? null;
}

export function saveAvatarForUser(userId, mimeType, data) {
  db.prepare(`
    INSERT INTO user_profiles (user_id, avatar_mime_type, avatar_data)
    VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      avatar_mime_type = excluded.avatar_mime_type,
      avatar_data = excluded.avatar_data,
      avatar_version = user_profiles.avatar_version + 1
  `).run(userId, mimeType, data);
  const version = db.prepare('SELECT avatar_version FROM user_profiles WHERE user_id = ?')
    .get(userId).avatar_version;
  return `/api/users/${userId}/avatar?v=${version}`;
}

export function deleteAvatarForUser(userId) {
  db.prepare(`
    UPDATE user_profiles
    SET avatar_mime_type = 'image/png',
        avatar_data = ?,
        avatar_version = avatar_version + 1
    WHERE user_id = ?
  `).run(Buffer.alloc(0), userId);
}