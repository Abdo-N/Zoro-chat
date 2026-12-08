const PROFILE_KEY_PREFIX = 'messaging-app-local-profiles:';

function storageKey(accountId) {
  if (!Number.isSafeInteger(accountId) || accountId < 1) {
    throw new TypeError('A valid signed-in account is required');
  }
  return `${PROFILE_KEY_PREFIX}${accountId}`;
}

export function getLocalProfile(accountId, subject) {
  if (typeof window === 'undefined' || typeof subject !== 'string' || subject.length === 0) {
    return {};
  }

  try {
    const saved = window.localStorage.getItem(storageKey(accountId));
    if (!saved) return {};
    const profiles = JSON.parse(saved);
    const profile = profiles?.[subject];
    if (!profile || typeof profile !== 'object') return {};
    return {
      nickname: typeof profile.nickname === 'string' ? profile.nickname : '',
      avatar: typeof profile.avatar === 'string' ? profile.avatar : '',
    };
  } catch (error) {
    console.warn('Could not read local profile preferences:', error.message);
    return {};
  }
}

export function saveLocalProfile(accountId, subject, profile) {
  if (typeof window === 'undefined' || typeof subject !== 'string' || subject.length === 0) {
    throw new TypeError('A profile subject and browser storage are required');
  }
  const key = storageKey(accountId);
  let profiles = {};
  try {
    profiles = JSON.parse(window.localStorage.getItem(key) || '{}');
  } catch {
    profiles = {};
  }

  const nickname = typeof profile.nickname === 'string' ? profile.nickname.trim().slice(0, 40) : '';
  const avatar = typeof profile.avatar === 'string' ? profile.avatar : '';
  if (avatar && (!/^data:image\/(?:jpeg|png|webp);base64,/.test(avatar) || avatar.length > 700_000)) {
    throw new RangeError('Profile picture data is invalid or too large');
  }
  profiles[subject] = { nickname, avatar };
  window.localStorage.setItem(key, JSON.stringify(profiles));
  return profiles[subject];
}
