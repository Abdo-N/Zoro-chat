import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeAudioBlob, MAX_AUDIO_BYTES } from '../src/api/audio.js';

test('encodes a supported voice recording into a message attachment', async () => {
  const attachment = await encodeAudioBlob(new Blob(
    [Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3])],
    { type: 'audio/webm;codecs=opus' },
  ));
  assert.deepEqual(attachment, {
    mimeType: 'audio/webm',
    fileName: 'voice-message.webm',
    data: 'GkXfow==',
  });
});

test('rejects unsupported voice formats and oversized recordings', async () => {
  await assert.rejects(encodeAudioBlob(new Blob(['x'], { type: 'audio/x-unknown' })), /unsupported/);
  await assert.rejects(encodeAudioBlob({
    type: 'audio/webm',
    size: MAX_AUDIO_BYTES + 1,
    arrayBuffer: async () => new ArrayBuffer(0),
  }), /5 MB or smaller/);
});
