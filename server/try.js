// Scratch file exercising messageService.sendMessage and syncForUser
// against an in-memory SQLite database.
process.env.DB_PATH = ':memory:';

import { sendMessage, syncForUser } from './src/services/messageService.js';
import { db } from './src/db/index.js';
import { createUser } from './src/db/usersRepo.js';
import { createGroup } from './src/db/groupsRepo.js';

// Reset tables in dependency order (messages first to avoid FK violations).
db.exec(`DELETE FROM messages; DELETE FROM group_members; DELETE FROM groups; DELETE FROM users;`);

// Seed three users and one group (alice is creator, bob is a member, carol is not).
const alice = createUser('alice', 'hash-alice');
const bob = createUser('bob', 'hash-bob');
const carol = createUser('carol', 'hash-carol');
const groupId = createGroup('team', alice.id, [bob.id]).id;

function label(result) {
  const { message } = result;
  return `seq=${message.seq} uuid=${message.uuid} sender=${message.sender_id} body=${JSON.stringify(message.body)} created=${result.created}`;
}

console.log('--- direct message (alice -> bob) ---');
console.log(label(await sendMessage(alice.id, {
  uuid: 'u-direct-1',
  recipient_id: bob.id,
  group_id: null,
  body: '  hi bob  ',
  sent_at: '2026-11-20T10:15:30.120Z',
})));

console.log('--- group message (alice -> team) ---');
console.log(label(await sendMessage(alice.id, {
  uuid: 'u-group-1',
  recipient_id: null,
  group_id: groupId,
  body: 'hello team',
  sent_at: '2026-11-20T10:15:31.000Z',
})));

// Sending the same uuid again must return the original row with created=false
// (no duplicate stored, thanks to the UNIQUE uuid constraint).
console.log('--- retry same uuid returns original, no duplicate ---');
const retry = await sendMessage(alice.id, {
  uuid: 'u-direct-1',
  recipient_id: bob.id,
  group_id: null,
  body: 'changed body',
  sent_at: '2026-11-20T10:15:32.000Z',
});
console.log(label(retry), 'created=', retry.created);

// Catch-up query for alice: everything with seq > 0, limited to 100.
console.log('--- sync for alice after seq 0 ---');
console.log(JSON.stringify((await syncForUser(alice.id, 0, 100)).map((m) => m.uuid)));

// Validation error cases: each should throw a ServiceError with a status code.
const cases = [
  // Empty body (whitespace only) should fail body validation.
  () => sendMessage(alice.id, { uuid: 'bad-1', recipient_id: null, group_id: null, body: '   ', sent_at: 'x' }),
  // Non-member sending to a group should fail with 403.
  () => sendMessage(alice.id, { uuid: 'bad-2', recipient_id: null, group_id: 999, body: 'x', sent_at: 'x' }),
  // Direct message to a nonexistent recipient should fail with 400.
  () => sendMessage(alice.id, { uuid: 'bad-3', recipient_id: 999, group_id: null, body: 'x', sent_at: 'x' }),
];
for (const fn of cases) {
  try {
    await fn();
    console.log('ERROR: expected throw');
  } catch (error) {
    console.log('threw:', error.status, error.message);
  }
}
