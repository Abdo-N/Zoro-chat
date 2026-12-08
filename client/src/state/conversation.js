const CLEARED_CONVERSATIONS_KEY = 'zoro-chat-cleared-conversations';
const READ_CONVERSATIONS_KEY = 'zoro-chat-read-conversations';

export function conversationKeyForMessage(message, currentUserId) {
  if (message.group_id) return `group:${message.group_id}`;

  const peerId = message.sender_id === currentUserId
    ? message.recipient_id
    : message.sender_id;
  return `user:${peerId}`;
}

export function conversationKeyForTarget(conversation) {
  if (!conversation) return null;
  return conversation.type === 'group'
    ? `group:${conversation.id}`
    : `user:${conversation.id}`;
}

export function clearedThroughFor(storage, userId, conversationKey) {
  if (!userId || !conversationKey) return 0;

  try {
    const saved = storage.getItem(CLEARED_CONVERSATIONS_KEY);
    if (!saved) return 0;
    const cleared = JSON.parse(saved);
    const cursor = cleared?.[userId]?.[conversationKey];
    return Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : 0;
  } catch (error) {
    console.warn('Could not read locally cleared conversation state:', error.message);
    return 0;
  }
}

export function saveClearedThrough(storage, userId, conversationKey, seq) {
  if (!Number.isSafeInteger(userId) || userId < 1 || !conversationKey
      || !Number.isSafeInteger(seq) || seq < 0) {
    throw new TypeError('A user, conversation, and valid sequence are required');
  }

  let cleared = {};
  const saved = storage.getItem(CLEARED_CONVERSATIONS_KEY);
  if (saved) {
    try {
      cleared = JSON.parse(saved);
    } catch (error) {
      console.warn('Replacing invalid locally cleared conversation state:', error.message);
    }
  }

  const userClears = cleared[userId] ?? {};
  userClears[conversationKey] = Math.max(userClears[conversationKey] ?? 0, seq);
  cleared[userId] = userClears;
  storage.setItem(CLEARED_CONVERSATIONS_KEY, JSON.stringify(cleared));
}

export function readThroughFor(storage, userId, conversationKey) {
  if (!userId || !conversationKey) return 0;

  try {
    const saved = storage.getItem(READ_CONVERSATIONS_KEY);
    if (!saved) return 0;
    const cursors = JSON.parse(saved);
    const cursor = cursors?.[userId]?.[conversationKey];
    return Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : 0;
  } catch (error) {
    console.warn('Could not read conversation read state:', error.message);
    return 0;
  }
}

export function saveReadThrough(storage, userId, conversationKey, seq) {
  if (!Number.isSafeInteger(userId) || userId < 1 || !conversationKey
      || !Number.isSafeInteger(seq) || seq < 0) {
    throw new TypeError('A user, conversation, and valid sequence are required');
  }

  let cursors = {};
  const saved = storage.getItem(READ_CONVERSATIONS_KEY);
  if (saved) {
    try {
      cursors = JSON.parse(saved);
    } catch (error) {
      console.warn('Replacing invalid conversation read state:', error.message);
    }
  }

  const userCursors = cursors[userId] ?? {};
  userCursors[conversationKey] = Math.max(userCursors[conversationKey] ?? 0, seq);
  cursors[userId] = userCursors;
  storage.setItem(READ_CONVERSATIONS_KEY, JSON.stringify(cursors));
}
