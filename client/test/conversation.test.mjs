import test from 'node:test';
import assert from 'node:assert/strict';
import { conversationKeyForMessage } from '../src/state/conversation.js';

test('a direct message is grouped under the other participant for either user', () => {
  const message = {
    sender_id: 1,
    recipient_id: 2,
    group_id: null,
  };

  assert.equal(conversationKeyForMessage(message, 1), 'user:2');
  assert.equal(conversationKeyForMessage(message, 2), 'user:1');
});

test('a group message is grouped under its group regardless of current user', () => {
  const message = {
    sender_id: 1,
    recipient_id: null,
    group_id: 9,
  };

  assert.equal(conversationKeyForMessage(message, 1), 'group:9');
  assert.equal(conversationKeyForMessage(message, 2), 'group:9');
});
