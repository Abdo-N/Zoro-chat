export function mascotReactionForMessage(message, currentUserId) {
  const isMine = message?.sender_id === currentUserId;
  const mimeType = message?.attachment?.mimeType || '';

  if (mimeType.startsWith('video/')) return isMine ? 'video-sent' : 'video-received';
  if (mimeType.startsWith('audio/')) return isMine ? 'voice-sent' : 'voice-received';
  return isMine ? 'sent' : 'received';
}
