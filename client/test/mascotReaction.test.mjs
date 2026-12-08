import test from 'node:test';
import assert from 'node:assert/strict';
import { mascotReactionForMessage } from '../src/state/mascotReaction.js';

test('mascot reactions distinguish sent and received text, video, and voice messages', () => {
  const userId = 4;
  assert.equal(mascotReactionForMessage({ sender_id: userId }, userId), 'sent');
  assert.equal(mascotReactionForMessage({ sender_id: 8 }, userId), 'received');
  assert.equal(mascotReactionForMessage({
    sender_id: 8,
    attachment: { mimeType: 'video/mp4' },
  }, userId), 'video-received');
  assert.equal(mascotReactionForMessage({
    sender_id: userId,
    attachment: { mimeType: 'audio/webm' },
  }, userId), 'voice-sent');
});
