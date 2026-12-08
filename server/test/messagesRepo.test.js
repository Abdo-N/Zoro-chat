import test from 'node:test';
import assert from 'node:assert/strict';

process.env.DB_PATH = ':memory:';

const [{ db }, messagesRepo, usersRepo, messageService] = await Promise.all([
  import('../src/db/index.js'),
  import('../src/db/messagesRepo.js'),
  import('../src/db/usersRepo.js'),
  import('../src/services/messageService.js'),
]);

function resetDatabase() {
  db.exec(`
    DELETE FROM messages;
    DELETE FROM group_members;
    DELETE FROM groups;
    DELETE FROM users;
  `);
  db.prepare("DELETE FROM sqlite_sequence WHERE name = 'message_deletions'").run();
}

function seedUsers() {
  const insert = db.prepare(`
    INSERT INTO users (username, password_hash)
    VALUES (?, 'test-hash')
  `);
  return {
    alice: Number(insert.run('alice').lastInsertRowid),
    bob: Number(insert.run('bob').lastInsertRowid),
    carol: Number(insert.run('carol').lastInsertRowid),
    dave: Number(insert.run('dave').lastInsertRowid),
  };
}

function insertMessage({ uuid, sender_id, recipient_id = null, group_id = null, body = uuid }) {
  return messagesRepo.insertIfNew({
    uuid,
    sender_id,
    recipient_id,
    group_id,
    body,
    sent_at: '2026-11-24T20:00:00.000Z',
  }).message;
}

test('message retries preserve a persisted GIF attachment', () => {
  resetDatabase();
  const { alice, bob } = seedUsers();
  const attachment = {
    mimeType: 'image/gif',
    fileName: 'wave.gif',
    data: Buffer.from('GIF89a').toString('base64'),
  };
  const message = messagesRepo.insertIfNew({
    uuid: 'gif-message',
    sender_id: alice,
    recipient_id: bob,
    group_id: null,
    body: '',
    sent_at: '2026-11-24T20:00:00.000Z',
    attachment,
  });
  const retry = messagesRepo.insertIfNew({
    uuid: 'gif-message',
    sender_id: alice,
    recipient_id: bob,
    group_id: null,
    body: '',
    sent_at: '2026-11-24T20:00:01.000Z',
  });

  assert.equal(message.created, true);
  assert.equal(retry.created, false);
  assert.deepEqual(message.message.attachment, attachment);
  assert.deepEqual(retry.message.attachment, attachment);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM message_attachments').get().count, 1);
});

test('message reactions are shared, account-aware, and removable', () => {
  resetDatabase();
  const { alice, bob } = seedUsers();
  const message = insertMessage({
    uuid: 'reaction-message',
    sender_id: alice,
    recipient_id: bob,
    body: 'hello',
  });

  const reacted = messagesRepo.setReactionForUser(message.seq, bob, '👍', true);
  assert.deepEqual(reacted.message.reactions, [
    { emoji: '👍', count: 1, reacted: true },
  ]);
  assert.deepEqual(messagesRepo.getAfterForUser(alice, 0, 100)[0].reactions, [
    { emoji: '👍', count: 1, reacted: false },
  ]);

  messagesRepo.setReactionForUser(message.seq, bob, '👍', false);
  assert.deepEqual(messagesRepo.getAfterForUser(alice, 0, 100)[0].reactions, []);
});

test('conversation search and read cursors stay scoped to the selected chat', () => {
  resetDatabase();
  const { alice, bob, carol } = seedUsers();
  const directMessage = insertMessage({
    uuid: 'find-this',
    sender_id: bob,
    recipient_id: alice,
    body: 'A searchable message',
  });
  insertMessage({
    uuid: 'not-this-chat',
    sender_id: carol,
    recipient_id: alice,
    body: 'A searchable message in another chat',
  });

  const results = messagesRepo.searchForUser(alice, 'searchable', { withUser: bob });
  assert.deepEqual(results.map((message) => message.seq), [directMessage.seq]);

  const updated = messagesRepo.setReadCursorForUser(alice, directMessage.seq, {
    withUser: bob,
  });
  assert.equal(updated.lastReadSeq, directMessage.seq);
  assert.deepEqual(messagesRepo.getReadCursorsForConversation(bob, {
    withUser: alice,
  }), [{ userId: alice, lastReadSeq: directMessage.seq }]);
  assert.deepEqual(messagesRepo.setReadCursorForUser(alice, 0, {
    withUser: bob,
  }), { lastReadSeq: directMessage.seq });

  assert.deepEqual(messagesRepo.setReadCursorForUser(alice, 999, {
    withUser: bob,
  }), { error: 'message_not_found' });
});

test('message service stores supported voice-message attachments', async () => {
  resetDatabase();
  const { alice, bob } = seedUsers();
  const attachment = {
    mimeType: 'audio/webm',
    fileName: 'voice-message.webm',
    data: Buffer.from([0x1a, 0x45, 0xdf, 0xa3]).toString('base64'),
  };
  const result = await messageService.sendMessage(alice, {
    uuid: 'voice-message',
    recipient_id: bob,
    body: '',
    sent_at: '2026-12-01T00:00:00.000Z',
    attachment,
  });

  assert.deepEqual(result.message.attachment, attachment);
  assert.deepEqual(messagesRepo.getAfterForUser(bob, 0, 100)[0].attachment, attachment);
});

test('message UUID retries return the original row without creating a duplicate', () => {
  resetDatabase();
  const { alice, bob } = seedUsers();
  const first = messagesRepo.insertIfNew({
    uuid: 'retry-uuid',
    sender_id: alice,
    recipient_id: bob,
    group_id: null,
    body: 'first body',
    sent_at: '2026-11-24T20:00:00.000Z',
  });
  const retry = messagesRepo.insertIfNew({
    uuid: 'retry-uuid',
    sender_id: alice,
    recipient_id: bob,
    group_id: null,
    body: 'changed retry body',
    sent_at: '2026-11-24T20:00:01.000Z',
  });

  assert.equal(first.created, true);
  assert.equal(retry.created, false);
  assert.deepEqual(retry.message, first.message);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM messages').get().count, 1);
});

test('user lookups expose password hashes only to username authentication lookup', () => {
  resetDatabase();
  const alice = usersRepo.createUser('alice', 'hashed-password');
  const bob = usersRepo.createUser('bob', 'other-hash');

  assert.equal('password_hash' in alice, false);
  assert.equal(usersRepo.findByUsername('alice').password_hash, 'hashed-password');
  assert.deepEqual(usersRepo.listAll(alice.id), [{ id: bob.id, username: 'bob' }]);
});

test('sync returns only visible messages in ascending global sequence order', () => {
  resetDatabase();
  const { alice, bob, carol, dave } = seedUsers();
  const groupId = Number(db.prepare(`
    INSERT INTO groups (name, created_by)
    VALUES ('team', ?)
  `).run(alice).lastInsertRowid);
  db.prepare('INSERT INTO group_members (group_id, user_id) VALUES (?, ?)').run(groupId, alice);

  const first = insertMessage({ uuid: 'direct-out', sender_id: alice, recipient_id: bob });
  insertMessage({ uuid: 'private', sender_id: carol, recipient_id: dave });
  const group = insertMessage({ uuid: 'group-msg', sender_id: bob, group_id: groupId });
  const directIn = insertMessage({ uuid: 'direct-in', sender_id: bob, recipient_id: alice });

  const visible = messagesRepo.getAfterForUser(alice, 0, 100);
  assert.deepEqual(visible.map((message) => message.uuid), [
    first.uuid,
    group.uuid,
    directIn.uuid,
  ]);
  assert.deepEqual(visible.map((message) => message.seq), [
    first.seq,
    group.seq,
    directIn.seq,
  ]);
  assert.equal(visible[1].sender_name, 'bob');
  assert.deepEqual(
    messagesRepo.getAfterForUser(alice, first.seq, 1).map((message) => message.uuid),
    [group.uuid],
  );
});

test('history paginates newest-first and supports a sequence cursor', () => {
  resetDatabase();
  const { alice, bob } = seedUsers();
  const first = insertMessage({ uuid: 'history-1', sender_id: alice, recipient_id: bob });
  const second = insertMessage({ uuid: 'history-2', sender_id: bob, recipient_id: alice });
  const third = insertMessage({ uuid: 'history-3', sender_id: alice, recipient_id: bob });

  const latest = messagesRepo.getHistory({ userId: alice, withUser: bob, limit: 2 });
  assert.deepEqual(latest.messages.map((message) => message.uuid), [third.uuid, second.uuid]);
  assert.equal(latest.hasMore, true);

  const older = messagesRepo.getHistory({
    userId: alice,
    withUser: bob,
    beforeSeq: second.seq,
    limit: 2,
  });
  assert.deepEqual(older.messages.map((message) => message.uuid), [first.uuid]);
  assert.equal(older.hasMore, false);
});

test('message deletion is sender-only and leaves a content-free tombstone', async () => {
  resetDatabase();
  const { alice, bob } = seedUsers();
  const message = insertMessage({ uuid: 'delete-me', sender_id: alice, recipient_id: bob });

  await assert.rejects(
    messageService.deleteMessageForUser(bob, message.seq),
    { status: 403, message: 'Only the sender can delete this message' },
  );
  const deleted = await messageService.deleteMessageForUser(alice, message.seq);
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.body, '');
  assert.equal(deleted.attachment, undefined);
  assert.equal(messagesRepo.getAfterForUser(bob, 0, 100).find(({ seq }) => seq === message.seq).deleted, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM message_deletions').get().count, 1);
});

test('deletion sync returns visible tombstones and advances beyond invisible events', async () => {
  resetDatabase();
  const { alice, bob, carol, dave } = seedUsers();
  const visible = insertMessage({ uuid: 'visible-delete', sender_id: alice, recipient_id: bob });
  const privateMessage = insertMessage({ uuid: 'private-delete', sender_id: carol, recipient_id: dave });
  await messageService.deleteMessageForUser(alice, visible.seq);
  await messageService.deleteMessageForUser(carol, privateMessage.seq);

  const page = await messageService.syncDeletionsForUser(bob, 0);
  assert.deepEqual(page.messages.map(({ uuid }) => uuid), ['visible-delete']);
  assert.equal(page.nextCursor, 2);
  assert.deepEqual(await messageService.syncDeletionsForUser(bob, page.nextCursor), {
    messages: [],
    nextCursor: 2,
  });
});

test('polls allow one vote per participant and changing it until the creator closes the poll', async () => {
  resetDatabase();
  const { alice, bob, carol } = seedUsers();
  const { message } = await messageService.sendMessage(alice, {
    uuid: 'poll-message',
    recipient_id: bob,
    body: 'Which color?',
    sent_at: '2026-12-01T00:00:00.000Z',
    poll: { options: ['Green', 'Blue'] },
  });

  assert.deepEqual(message.poll, {
    options: [
      { index: 0, label: 'Green', votes: 0 },
      { index: 1, label: 'Blue', votes: 0 },
    ],
    myVote: null,
    closed: false,
  });
  const firstVote = await messageService.voteOnPoll(bob, message.seq, 1);
  assert.equal(firstVote.poll.options[1].votes, 1);
  assert.equal(firstVote.poll.myVote, 1);

  const changedVote = await messageService.voteOnPoll(bob, message.seq, 0);
  assert.equal(changedVote.poll.options[0].votes, 1);
  assert.equal(changedVote.poll.options[1].votes, 0);
  assert.equal(changedVote.poll.myVote, 0);
  await assert.rejects(messageService.closePoll(bob, message.seq), {
    status: 403,
    message: 'Only the poll creator can close it',
  });
  await messageService.closePoll(alice, message.seq);
  await assert.rejects(messageService.voteOnPoll(bob, message.seq, 1), {
    status: 409,
    message: 'This poll is closed',
  });
  await assert.rejects(messageService.voteOnPoll(carol, message.seq, 1), {
    status: 404,
    message: 'Message not found',
  });
});

test('conversation members can pin and unpin messages for everyone', async () => {
  resetDatabase();
  const { alice, bob, carol } = seedUsers();
  const message = insertMessage({ uuid: 'pin-me', sender_id: alice, recipient_id: bob });

  const pinned = await messageService.setMessagePinned(bob, message.seq, true);
  assert.equal(pinned.pinned.pinned_by, bob);
  assert.equal(
    messagesRepo.getPinnedForConversation(alice, { withUser: bob })[0].seq,
    message.seq,
  );
  await assert.rejects(messageService.setMessagePinned(carol, message.seq, false), {
    status: 404,
    message: 'Message not found',
  });

  const unpinned = await messageService.setMessagePinned(alice, message.seq, false);
  assert.equal(unpinned.pinned, undefined);
  assert.deepEqual(messagesRepo.getPinnedForConversation(bob, { withUser: alice }), []);
});

test('schema rejects messages with both or neither destination', () => {
  resetDatabase();
  const { alice, bob } = seedUsers();
  const insert = db.prepare(`
    INSERT INTO messages (uuid, sender_id, recipient_id, group_id, body, sent_at)
    VALUES (?, ?, ?, ?, 'invalid', '2026-11-24T20:00:00.000Z')
  `);

  assert.throws(() => insert.run('neither', alice, null, null));
  assert.throws(() => insert.run('both', alice, bob, 1));
});
