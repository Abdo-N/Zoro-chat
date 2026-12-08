import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearedThroughFor,
  conversationKeyForTarget,
  readThroughFor,
  saveClearedThrough,
  saveReadThrough,
} from '../src/state/conversation.js';

function memoryStorage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
}

test('conversation clear cursors are per account and conversation', () => {
  const storage = memoryStorage();
  const directChat = conversationKeyForTarget({ type: 'user', id: 8 });
  const groupChat = conversationKeyForTarget({ type: 'group', id: 8 });

  saveClearedThrough(storage, 3, directChat, 20);
  saveClearedThrough(storage, 3, directChat, 12);
  saveClearedThrough(storage, 3, groupChat, 7);

  assert.equal(clearedThroughFor(storage, 3, directChat), 20);
  assert.equal(clearedThroughFor(storage, 3, groupChat), 7);
  assert.equal(clearedThroughFor(storage, 4, directChat), 0);
});

test('read cursors are per account and conversation and only move forward', () => {
  const storage = memoryStorage();
  const directChat = conversationKeyForTarget({ type: 'user', id: 8 });
  const groupChat = conversationKeyForTarget({ type: 'group', id: 8 });

  saveReadThrough(storage, 3, directChat, 20);
  saveReadThrough(storage, 3, directChat, 12);
  saveReadThrough(storage, 3, groupChat, 7);

  assert.equal(readThroughFor(storage, 3, directChat), 20);
  assert.equal(readThroughFor(storage, 3, groupChat), 7);
  assert.equal(readThroughFor(storage, 4, directChat), 0);
});
