export const MAX_AVATAR_BYTES = 500_000;
const AVATAR_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export async function encodeAvatar(file) {
  if (!file || !AVATAR_TYPES.has(file.type)) {
    throw new TypeError('Choose a PNG, JPEG, or WebP profile picture');
  }
  if (!Number.isSafeInteger(file.size) || file.size < 1 || file.size > MAX_AVATAR_BYTES) {
    throw new RangeError('Profile pictures must be 500 KB or smaller');
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return `data:${file.type};base64,${btoa(binary)}`;
}
