export function upsertMessage(messages, incoming) {
  if (!incoming || typeof incoming.uuid !== 'string' || incoming.uuid.length === 0) {
    return messages;
  }

  const index = messages.findIndex((message) => message.uuid === incoming.uuid);
  if (index === -1) {
    return [...messages, incoming].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  }

  const existing = messages[index];
  if (existing.deleted) return messages;

  if (!incoming.deleted) {
    const pollChanged = JSON.stringify(existing.poll) !== JSON.stringify(incoming.poll);
    const pinChanged = JSON.stringify(existing.pinned) !== JSON.stringify(incoming.pinned);
    const reactionsChanged = JSON.stringify(existing.reactions || []) !== JSON.stringify(incoming.reactions || []);
    if (!pollChanged && !pinChanged && !reactionsChanged) return messages;
  }

  const updated = [...messages];
  updated[index] = { ...existing, ...incoming };
  if (incoming.deleted) delete updated[index].attachment;
  return updated.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
}
