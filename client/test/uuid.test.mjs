import test from 'node:test';
import assert from 'node:assert/strict';
import { createUuid } from '../src/api/uuid.js';

test('createUuid uses the browser-provided randomUUID when available', () => {
  assert.equal(
    createUuid({ randomUUID: () => 'browser-generated-uuid' }),
    'browser-generated-uuid',
  );
});

test('createUuid falls back to secure random bytes and returns a v4 UUID', () => {
  const cryptoApi = {
    getRandomValues(bytes) {
      bytes.fill(0);
      return bytes;
    },
  };

  const uuid = createUuid(cryptoApi);

  assert.match(uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('createUuid reports when secure randomness is unavailable', () => {
  assert.throws(
    () => createUuid({}),
    /Secure random number generation is unavailable/,
  );
});
