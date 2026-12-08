export function conversationKeyForMessage(message, currentUserId) {
  if (message.group_id) return `group:${message.group_id}`;

  const peerId = message.sender_id === currentUserId
    ? message.recipient_id
    : message.sender_id;
  return `user:${peerId}`;
}
