import { db } from './index.js';

const preferenceForUser = db.prepare(`
  SELECT theme, updated_at
  FROM user_preferences
  WHERE user_id = ?
`);

const savePreference = db.prepare(`
  INSERT INTO user_preferences (user_id, theme, updated_at)
  VALUES (?, ?, datetime('now'))
  ON CONFLICT(user_id) DO UPDATE SET
    theme = excluded.theme,
    updated_at = datetime('now')
`);

export function getForUser(userId) {
  const saved = preferenceForUser.get(userId);
  return { theme: saved?.theme ?? 'ocean' };
}

export function saveForUser(userId, theme) {
  savePreference.run(userId, theme);
  return getForUser(userId);
}
