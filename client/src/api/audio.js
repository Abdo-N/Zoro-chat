export const MAX_AUDIO_BYTES = 5_000_000;
export const AUDIO_MIME_TYPES = new Set([
  'audio/mp4',
  'audio/mpeg',
  'audio/ogg',
  'audio/wav',
  'audio/webm',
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

function extensionFor(mimeType) {
  return {
    'audio/mp4': 'm4a',
    'audio/mpeg': 'mp3',
    'audio/ogg': 'ogg',
    'audio/wav': 'wav',
    'audio/webm': 'webm',
  }[mimeType];
}

export async function encodeAudioBlob(blob) {
  const mimeType = typeof blob?.type === 'string'
    ? blob.type.split(';', 1)[0].toLowerCase()
    : '';
  if (!AUDIO_MIME_TYPES.has(mimeType)) {
    throw new TypeError('This browser produced an unsupported voice-message format');
  }
  if (!Number.isSafeInteger(blob.size) || blob.size < 1 || blob.size > MAX_AUDIO_BYTES) {
    throw new RangeError('Voice messages must be 5 MB or smaller');
  }

  return {
    mimeType,
    fileName: `voice-message.${extensionFor(mimeType)}`,
    data: toBase64(await blob.arrayBuffer()),
  };
}
