import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { once } from 'node:events';

process.env.JWT_SECRET = 'auth-routes-test-secret-not-for-production';
const { createAuthRouter } = await import('../src/routes/auth.js');

test('auth routes validate registration, protect credentials, and list other users', async (t) => {
  const accounts = new Map();
  const avatars = new Map();
  let nextId = 1;
  const usersRepo = {
    createUser(username, password_hash) {
      if (accounts.has(username)) {
        throw Object.assign(new Error('UNIQUE constraint failed: users.username'), {
          code: 'SQLITE_CONSTRAINT_UNIQUE',
        });
      }

      const user = {
        id: nextId++,
        username,
        password_hash,
        created_at: '2026-12-06 00:00:00',
      };
      accounts.set(username, user);
      return { id: user.id, username: user.username };
    },
    findByUsername(username) {
      const user = accounts.get(username);
      if (!user) return null;
      const avatar = avatars.get(user.id);
      return avatar
        ? { ...user, avatar_url: `/api/users/${user.id}/avatar?v=${avatar.version}` }
        : user;
    },
    listAll(excludeUserId) {
      return [...accounts.values()]
        .filter(user => user.id !== excludeUserId)
        .map((user) => {
          const avatar = avatars.get(user.id);
          return {
            id: user.id,
            username: user.username,
            ...(avatar ? { avatar_url: `/api/users/${user.id}/avatar?v=${avatar.version}` } : {}),
          };
        });
    },
    getAvatarById(userId) {
      const avatar = avatars.get(userId);
      return avatar ? { mime_type: avatar.mimeType, data: avatar.data } : null;
    },
    saveAvatarForUser(userId, mimeType, data) {
      const version = (avatars.get(userId)?.version ?? 0) + 1;
      avatars.set(userId, { mimeType, data, version });
      return `/api/users/${userId}/avatar?v=${version}`;
    },
    deleteAvatarForUser(userId) {
      avatars.delete(userId);
    },
  };

  const app = express();
  app.use(express.json());
  app.use('/api', createAuthRouter({ usersRepo }));
  app.use((error, _req, res, _next) => {
    res.status(error.status || 500).json({ error: error.message });
  });

  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  }));
  const baseUrl = `http://127.0.0.1:${server.address().port}/api`;
  const origin = `http://127.0.0.1:${server.address().port}`;
  const postJson = (path, body) => fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

  for (const body of [
    { username: 'ab', password: 'valid-password' },
    { username: 'invalid-name', password: 'valid-password' },
    { username: 'valid_name', password: '12345' },
  ]) {
    const response = await postJson('/auth/register', body);
    assert.equal(response.status, 400);
  }
  assert.equal(accounts.size, 0);

  const registered = await postJson('/auth/register', {
    username: 'sameh_1',
    password: 'secure-password',
  });
  assert.equal(registered.status, 201);
  const registration = await registered.json();
  assert.deepEqual(registration.user, { id: 1, username: 'sameh_1' });
  assert.equal('password_hash' in registration, false);
  assert.match(accounts.get('sameh_1').password_hash, /^\$2[aby]\$10\$/);
  assert.ok(registration.token);

  const duplicate = await postJson('/auth/register', {
    username: 'sameh_1',
    password: 'secure-password',
  });
  assert.equal(duplicate.status, 409);

  const wrongPassword = await postJson('/auth/login', {
    username: 'sameh_1',
    password: 'incorrect-password',
  });
  const unknownUser = await postJson('/auth/login', {
    username: 'unknown',
    password: 'incorrect-password',
  });
  assert.equal(wrongPassword.status, 401);
  assert.equal(unknownUser.status, 401);
  assert.deepEqual(await wrongPassword.json(), await unknownUser.json());

  const login = await postJson('/auth/login', {
    username: 'sameh_1',
    password: 'secure-password',
  });
  assert.equal(login.status, 200);
  const loginResult = await login.json();
  assert.deepEqual(loginResult.user, registration.user);
  assert.equal('password_hash' in loginResult, false);

  const unauthorizedUsers = await fetch(`${baseUrl}/users`);
  assert.equal(unauthorizedUsers.status, 401);

  accounts.set('other_user', {
    id: 2,
    username: 'other_user',
    password_hash: 'must-not-be-returned',
  });
  const usersResponse = await fetch(`${baseUrl}/users`, {
    headers: { authorization: `Bearer ${loginResult.token}` },
  });
  assert.equal(usersResponse.status, 200);
  assert.deepEqual(await usersResponse.json(), {
    users: [{ id: 2, username: 'other_user' }],
  });

  const avatarBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const avatar = await fetch(`${baseUrl}/users/me/avatar`, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${loginResult.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      mimeType: 'image/png',
      data: avatarBytes.toString('base64'),
    }),
  });
  assert.equal(avatar.status, 200);
  const avatarResult = await avatar.json();
  assert.equal(avatarResult.user.avatar_url, '/api/users/1/avatar?v=1');

  const publicAvatar = await fetch(`${origin}${avatarResult.user.avatar_url}`);
  assert.equal(publicAvatar.status, 200);
  assert.equal(publicAvatar.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await publicAvatar.arrayBuffer()), avatarBytes);

  const removed = await fetch(`${baseUrl}/users/me/avatar`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${loginResult.token}` },
  });
  assert.equal(removed.status, 200);
  assert.equal('avatar_url' in (await removed.json()).user, false);
});