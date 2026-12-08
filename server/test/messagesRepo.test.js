import test from 'node:test';
import assert from 'node:assert/strict';

process.env.DB_PATH = ':memory:';

const [{ db }, messagesRepo, usersRepo] = await Promise.all([
  import('../src/db/index.js'),
  import('../src/db/messagesRepo.js'),
  import('../src/db/usersRepo.js'),
]);

function resetDatabase() {
  db.exec(`
    DELETE FROM messages;
    DELETE FROM group_members;
    DELETE FROM groups;
    DELETE FROM users;
  `);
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
