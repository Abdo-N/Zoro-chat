import { apiFetch } from './http.js';

function messageFromResult(result) {
  if (!result?.message || !Number.isSafeInteger(result.message.seq)) {
    throw new Error('Server returned an invalid message update');
  }
  return result.message;
}

export async function fetchPinnedMessages(conversation) {
  if (
    !conversation
    || !['user', 'group'].includes(conversation.type)
    || !Number.isSafeInteger(conversation.id)
    || conversation.id < 1
  ) {
    throw new TypeError('A valid conversation is required');
  }
  const query = new URLSearchParams({
    [conversation.type === 'user' ? 'with' : 'group']: String(conversation.id),
  });
  const result = await apiFetch(`/api/pins?${query}`);
  if (!Array.isArray(result?.messages)) {
    throw new Error('Server returned an invalid pinned-message list');
  }
  return result.messages;
}

export async function voteOnPoll(seq, optionIndex) {
  if (!Number.isSafeInteger(seq) || seq < 1 || !Number.isSafeInteger(optionIndex) || optionIndex < 0) {
    throw new TypeError('A message sequence and poll option are required');
  }
  return messageFromResult(await apiFetch(`/api/messages/${seq}/polls/votes`, {
    method: 'POST',
    body: { option_index: optionIndex },
  }));
}

export async function closePoll(seq) {
  if (!Number.isSafeInteger(seq) || seq < 1) {
    throw new TypeError('A saved poll message is required');
  }
  return messageFromResult(await apiFetch(`/api/messages/${seq}/polls/close`, {
    method: 'POST',
    body: {},
  }));
}

export async function setMessagePinned(seq, pinned) {
  if (!Number.isSafeInteger(seq) || seq < 1 || typeof pinned !== 'boolean') {
    throw new TypeError('A saved message and pin state are required');
  }
  return messageFromResult(await apiFetch(`/api/messages/${seq}/pin`, {
    method: pinned ? 'POST' : 'DELETE',
  }));
}

function conversationQuery(conversation) {
  if (
    !conversation
    || !['user', 'group'].includes(conversation.type)
    || !Number.isSafeInteger(conversation.id)
    || conversation.id < 1
  ) {
    throw new TypeError('A valid conversation is required');
  }
  return new URLSearchParams({
    [conversation.type === 'user' ? 'with' : 'group']: String(conversation.id),
  });
}

export async function searchConversationMessages(query, conversation) {
  if (typeof query !== 'string' || query.trim().length < 1 || query.trim().length > 100) {
    throw new TypeError('Search text must be between 1 and 100 characters');
  }
  const params = conversationQuery(conversation);
  params.set('q', query.trim());
  const result = await apiFetch(`/api/messages/search?${params}`);
  if (!Array.isArray(result?.messages)) {
    throw new Error('Server returned invalid search results');
  }
  return result.messages;
}

export async function setMessageReaction(seq, emoji, active) {
  if (!Number.isSafeInteger(seq) || seq < 1 || typeof emoji !== 'string' || typeof active !== 'boolean') {
    throw new TypeError('A saved message, reaction emoji, and active state are required');
  }
  return messageFromResult(await apiFetch(`/api/messages/${seq}/reactions`, {
    method: 'POST',
    body: { emoji, active },
  }));
}

export async function markConversationRead(conversation, seq) {
  if (!Number.isSafeInteger(seq) || seq < 0) {
    throw new TypeError('A valid conversation read cursor is required');
  }
  const params = conversationQuery(conversation);
  const result = await apiFetch('/api/messages/read', {
    method: 'PUT',
    body: { [params.has('with') ? 'with' : 'group']: Number(params.get('with') || params.get('group')), seq },
  });
  if (!Number.isSafeInteger(result?.lastReadSeq) || result.lastReadSeq < 0) {
    throw new Error('Server returned an invalid read cursor');
  }
  return result.lastReadSeq;
}

export async function fetchReadReceipts(conversation) {
  const params = conversationQuery(conversation);
  const result = await apiFetch(`/api/messages/read-receipts?${params}`);
  if (!Array.isArray(result?.receipts)) {
    throw new Error('Server returned invalid read receipts');
  }
  return result.receipts;
}
