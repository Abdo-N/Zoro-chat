import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { once } from 'node:events';

process.env.JWT_SECRET = 'auth-routes-test-secret-not-for-production';
const { createAuthRouter } = await import('../src/routes/auth.js');

test('auth routes validate registration, protect credentials, and list other users', async (t) => {
  const accounts = new Map();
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
      return accounts.get(username) ?? null;
    },
    listAll(excludeUserId) {
      return [...accounts.values()].filter(user => user.id !== excludeUserId);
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
});