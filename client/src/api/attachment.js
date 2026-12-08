export const MAX_IMAGE_BYTES = 700 * 1024;
export const IMAGE_MIME_TYPES = new Set([
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/webp',
]);

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;

  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }

  return btoa(binary);
}

export async function encodeImageFile(file) {
  if (!file || !IMAGE_MIME_TYPES.has(file.type)) {
    throw new TypeError('Choose a PNG, JPEG, WebP, or GIF image');
  }
  if (!Number.isSafeInteger(file.size) || file.size < 1 || file.size > MAX_IMAGE_BYTES) {
    throw new RangeError('Images must be smaller than 700 KB');
  }

  return {
    mimeType: file.type,
    fileName: file.name || 'image',
    data: toBase64(await file.arrayBuffer()),
  };
}
