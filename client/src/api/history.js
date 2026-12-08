import { apiFetch } from './http.js';

export const HISTORY_PAGE_SIZE = 50;

export function conversationHistoryPath(conversation, before, limit = HISTORY_PAGE_SIZE) {
  if (
    !conversation
    || !['user', 'group'].includes(conversation.type)
    || !Number.isSafeInteger(conversation.id)
    || conversation.id < 1
  ) {
    throw new TypeError('A valid conversation is required');
  }
  if (before !== undefined && (!Number.isSafeInteger(before) || before < 0)) {
    throw new RangeError('before must be a non-negative integer');
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > HISTORY_PAGE_SIZE) {
    throw new RangeError(`limit must be an integer between 1 and ${HISTORY_PAGE_SIZE}`);
  }

  const params = new URLSearchParams({ limit: String(limit) });
  params.set(conversation.type === 'user' ? 'with' : 'group', String(conversation.id));
  if (before !== undefined) params.set('before', String(before));
  return `/history?${params}`;
}

export async function fetchConversationHistory(conversation, before, limit = HISTORY_PAGE_SIZE) {
  const result = await apiFetch(conversationHistoryPath(conversation, before, limit));
  if (!Array.isArray(result?.messages) || typeof result.hasMore !== 'boolean') {
    throw new Error('Server returned an invalid conversation history page');
  }
  return result;
}
