import test from 'node:test';
import assert from 'node:assert/strict';

process.env.DB_PATH = ':memory:';
const [{ createUser, findById, getAvatarById, saveAvatarForUser, deleteAvatarForUser }, { db }] =
  await Promise.all([
    import('../src/db/usersRepo.js'),
    import('../src/db/index.js'),
  ]);

test('profile pictures are shared through versioned public URLs and can be removed', () => {
  db.exec('DELETE FROM user_profiles; DELETE FROM users;');
  const user = createUser('avatar-user', 'test-hash');
  const avatarBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const firstUrl = saveAvatarForUser(user.id, 'image/png', avatarBytes);
  assert.equal(firstUrl, `/api/users/${user.id}/avatar?v=1`);
  assert.equal(findById(user.id).avatar_url, firstUrl);
  assert.deepEqual(getAvatarById(user.id), {
    mime_type: 'image/png',
    data: avatarBytes,
    avatar_version: 1,
  });

  deleteAvatarForUser(user.id);
  assert.equal(findById(user.id).avatar_url, undefined);
  assert.equal(getAvatarById(user.id), null);

  const secondUrl = saveAvatarForUser(user.id, 'image/png', avatarBytes);
  assert.equal(secondUrl, `/api/users/${user.id}/avatar?v=3`);
});
