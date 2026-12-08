import test from 'node:test';
import assert from 'node:assert/strict';
import {
  conversationHistoryPath,
  fetchConversationHistory,
} from '../src/api/history.js';

test('history path loads the latest direct-message page', () => {
  assert.equal(
    conversationHistoryPath({ type: 'user', id: 42 }),
    '/history?limit=50&with=42',
  );
});

test('history path allows a smaller page for conversation previews', () => {
  assert.equal(
    conversationHistoryPath({ type: 'group', id: 8 }, undefined, 1),
    '/history?limit=1&group=8',
  );
});

test('history path paginates older group messages by sequence', () => {
  assert.equal(
    conversationHistoryPath({ type: 'group', id: 8 }, 120),
    '/history?limit=50&group=8&before=120',
  );
});

test('history path rejects invalid conversation IDs and cursors', () => {
  assert.throws(() => conversationHistoryPath({ type: 'user', id: 0 }), /valid conversation/);
  assert.throws(() => conversationHistoryPath({ type: 'direct', id: 42 }), /valid conversation/);
  assert.throws(() => conversationHistoryPath({ type: 'group', id: 8 }, -1), /before/);
});

test('history loader returns the server page', async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (path) => {
    assert.equal(path, '/api/history?limit=50&with=42');
    return new Response(JSON.stringify({
      messages: [{ uuid: 'history-message', seq: 10 }],
      hasMore: true,
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const page = await fetchConversationHistory({ type: 'user', id: 42 });
  assert.deepEqual(page, {
    messages: [{ uuid: 'history-message', seq: 10 }],
    hasMore: true,
  });
});

test('history loader rejects malformed server pages', async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('{}', {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  await assert.rejects(
    fetchConversationHistory({ type: 'group', id: 8 }),
    /invalid conversation history page/,
  );
});
