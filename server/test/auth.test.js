import test from 'node:test';

import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';

const TEST_SECRET = 'auth-test-secret-not-for-production';
process.env.JWT_SECRET = TEST_SECRET;
const {
  hashPassword,
  requireAuth,
  signToken,
  verifyPassword,
  verifySocketToken,
  verifyToken,
} = await import('../src/auth/index.js');

test('password hashing uses a hash and verifies matching credentials', async () => {
  const password = 'correct horse battery staple';
  const passwordHash = await hashPassword(password);

  assert.notEqual(passwordHash, password);
  assert.match(passwordHash, /^\$2[aby]\$10\$/);
  assert.equal(await verifyPassword(password, passwordHash), true);
  assert.equal(await verifyPassword('wrong password', passwordHash), false);
});

test('signed tokens contain the user identity and expire after seven days', () => {
  const token = signToken({ id: 12, username: 'sameh' });

  assert.deepEqual(verifyToken(token), { id: 12, username: 'sameh' });

  const payload = jwt.decode(token);
  assert.equal(payload.exp - payload.iat, 7 * 24 * 60 * 60);
});

test('verification rejects invalid, expired, and invalid-identity tokens', () => {
  const expiredToken = jwt.sign({
    id: 12,
    username: 'sameh',
    exp: Math.floor(Date.now() / 1000) - 1,
  }, TEST_SECRET);
  const invalidIdentityToken = jwt.sign({ id: '12', username: 'sameh' }, TEST_SECRET);

  assert.throws(() => verifyToken('not-a-token'), /jwt malformed/i);
  assert.throws(() => verifyToken(expiredToken), /expired/i);
  assert.throws(() => verifyToken(invalidIdentityToken), /payload is invalid/i);
});

test('requireAuth accepts a bearer token and rejects missing or invalid credentials', () => {
  const user = { id: 12, username: 'sameh' };
  const token = signToken(user);
  const acceptedRequest = { get: () => `Bearer ${token}` };
  let continued = false;

  requireAuth(acceptedRequest, {}, () => {
    continued = true;
  });

  assert.equal(continued, true);
  assert.deepEqual(acceptedRequest.user, user);

  for (const authorization of [undefined, 'Basic abc', 'Bearer invalid']) {
    let status;
    let body;
    const response = {
      status(value) {
        status = value;
        return this;
      },
      json(value) {
        body = value;
        return this;
      },
    };

    requireAuth(
      { get: () => authorization },
      response,
      () => assert.fail('invalid credentials must not continue'),
    );

    assert.equal(status, 401);
    assert.ok(body.error);
  }
});

test('socket token verification returns the identity and rejects invalid tokens', () => {
  const token = signToken({ id: 12, username: 'sameh' });

  assert.deepEqual(verifySocketToken(token), { id: 12, username: 'sameh' });
  assert.throws(() => verifySocketToken('invalid'), /jwt malformed/i);
});