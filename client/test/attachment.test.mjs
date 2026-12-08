import test from 'node:test';
import assert from 'node:assert/strict';
import {
  encodeImageFile,
  IMAGE_MIME_TYPES,
  MAX_IMAGE_BYTES,
} from '../src/api/attachment.js';

test('image and GIF file types are supported', () => {
  assert.deepEqual([...IMAGE_MIME_TYPES].sort(), [
    'image/gif',
    'image/jpeg',
    'image/png',
    'image/webp',
  ]);
});

test('encodeImageFile converts image bytes to a message attachment', async () => {
  const attachment = await encodeImageFile({
    type: 'image/gif',
    name: 'wave.gif',
    size: 3,
    async arrayBuffer() {
      return Uint8Array.from([71, 73, 70]).buffer;
    },
  });

  assert.deepEqual(attachment, {
    mimeType: 'image/gif',
    fileName: 'wave.gif',
    data: 'R0lG',
  });
});

test('encodeImageFile rejects unsupported types and oversized files', async () => {
  const file = {
    type: 'image/svg+xml',
    name: 'graphic.svg',
    size: 5,
    async arrayBuffer() {
      return new ArrayBuffer(5);
    },
  };
  await assert.rejects(encodeImageFile(file), /Choose a PNG/);
  await assert.rejects(encodeImageFile({
    ...file,
    type: 'image/png',
    size: MAX_IMAGE_BYTES + 1,
  }), /5 MB or smaller/);

  const maxSizeAttachment = await encodeImageFile({
    type: 'image/png',
    name: 'large.png',
    size: MAX_IMAGE_BYTES,
    async arrayBuffer() {
      return new Uint8Array(MAX_IMAGE_BYTES).buffer;
    },
  });
  assert.equal(maxSizeAttachment.data.length, Math.ceil(MAX_IMAGE_BYTES / 3) * 4);
});
