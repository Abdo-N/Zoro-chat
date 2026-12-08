import test from 'node:test';
import assert from 'node:assert/strict';
import { upsertMessage } from '../src/state/messageList.js';

test('message list inserts by server sequence and ignores duplicate live delivery', () => {
  const newest = { uuid: 'newest', seq: 9, body: 'newest' };
  const older = { uuid: 'older', seq: 4, body: 'older' };
  const messages = upsertMessage([newest], older);
  assert.deepEqual(messages.map(({ uuid }) => uuid), ['older', 'newest']);
  assert.equal(upsertMessage(messages, { ...older }), messages);
});

test('a deletion event replaces an existing message with its tombstone', () => {
  const original = {
    uuid: 'gone',
    seq: 7,
    body: 'private text',
    attachment: { mimeType: 'image/gif', data: 'R0lG' },
  };
  const deleted = { uuid: 'gone', seq: 7, body: '', deleted: true };
  const result = upsertMessage([original], deleted);
  assert.deepEqual(result, [deleted]);
  assert.equal(upsertMessage(result, original), result);
});

test('poll and pin updates replace the cached message while retaining other fields', () => {
  const original = {
    uuid: 'poll',
    seq: 12,
    body: 'Which one?',
    poll: { options: [{ index: 0, label: 'A', votes: 0 }], myVote: null, closed: false },
  };
  const updated = upsertMessage([original], {
    ...original,
    poll: { options: [{ index: 0, label: 'A', votes: 1 }], myVote: 0, closed: false },
    pinned: { pinned_by: 3, pinned_at: '2026-12-01T00:00:00Z' },
  });
  assert.equal(updated[0].poll.myVote, 0);
  assert.equal(updated[0].poll.options[0].votes, 1);
  assert.equal(updated[0].pinned.pinned_by, 3);
  assert.equal(updated[0].body, original.body);
});

test('message reaction updates replace the cached message', () => {
  const attachment = { mimeType: 'image/gif', data: 'R0lGODlh' };
  const original = {
    seq: 3,
    uuid: 'reaction-message',
    body: 'hello',
    attachment,
    reactions: [],
  };
  const messages = [original];
  const updated = upsertMessage(messages, {
    ...original,
    reactions: [{ emoji: '👍', count: 1, reacted: true }],
  });

  assert.notEqual(updated, messages);
  assert.deepEqual(updated[0].reactions, [{ emoji: '👍', count: 1, reacted: true }]);
  assert.equal(updated[0].attachment, attachment);
  const removed = upsertMessage(updated, { ...updated[0], reactions: [] });
  assert.equal(removed[0].reactions.length, 0);
});
