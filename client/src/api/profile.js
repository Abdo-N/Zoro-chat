import { apiFetch } from './http.js';

const AVATAR_DATA_URL = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/;

function userFromResult(result) {
  if (!result?.user || !Number.isSafeInteger(result.user.id)) {
    throw new Error('Server returned an invalid profile response');
  }
  return result.user;
}

export async function saveMyAvatar(dataUrl) {
  const match = typeof dataUrl === 'string' ? dataUrl.match(AVATAR_DATA_URL) : null;
  if (!match) throw new TypeError('Choose a valid PNG, JPEG, or WebP profile picture');
  const user = userFromResult(await apiFetch('/api/users/me/avatar', {
    method: 'PUT',
    body: { mimeType: match[1], data: match[2] },
  }));
  if (typeof user.avatar_url !== 'string') {
    throw new Error('Server did not return the saved profile picture URL');
  }
  return user;
}

export async function removeMyAvatar() {
  const user = userFromResult(await apiFetch('/api/users/me/avatar', { method: 'DELETE' }));
  if (user.avatar_url !== undefined) {
    throw new Error('Server did not remove the profile picture');
  }
  return user;
}
