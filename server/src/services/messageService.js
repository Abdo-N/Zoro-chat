import { findById } from '../db/usersRepo.js';
import { isMember } from '../db/groupsRepo.js';
import {
  deleteForUser,
  getDeletionsForUser,
  insertIfNew,
  getAfterForUser,
  getPinnedForConversation,
  getReadCursorsForConversation,
  searchForUser,
  setReadCursorForUser,
  setReactionForUser,
  setPinForUser,
  voteForPoll,
  closePollForUser,
} from '../db/messagesRepo.js';

// Typed error the service throws when client input is invalid.
// Callers can read error.status to map to an HTTP status or socket error code.
export class ServiceError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'ServiceError';
    this.status = status;
  }
}

// Hard cap on message body length, matching the contract (1..2000 chars).
const MAX_BODY_LENGTH = 2000;
const MAX_ATTACHMENT_BYTES = 5_000_000;
const ALLOWED_REACTIONS = new Set(['👍', '❤️', '😂', '😮', '😢', '🎉']);
const ALLOWED_ATTACHMENT_TYPES = new Set([
  'audio/mp4',
  'audio/mpeg',
  'audio/ogg',
  'audio/wav',
  'audio/webm',
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/webp',
]);

// Ensures a value is a positive integer (>= 1). Used for ids and page limits.
function requirePositiveInteger(value, name) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) {
    throw new ServiceError(400, `${name} must be a positive integer`);
  }
  return number;
}

// Ensures a value is a non-negative integer, with an optional fallback when absent.
// Used for pagination cursors like after_seq.
function requireNonNegativeInteger(value, name, fallback = 0) {
  if (value === undefined || value === null) return fallback;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) {
    throw new ServiceError(400, `${name} must be a non-negative integer`);
  }
  return number;
}

// Ensures a value is a non-empty string, returning the trimmed value.
// Used for uuid, body, and sent_at.
function requireNonEmptyString(value, name) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ServiceError(400, `${name} must be a non-empty string`);
  }
  return value.trim();
}

// Validates the message body: trimmed, between 1 and MAX_BODY_LENGTH characters.
function validateBody(body) {
  const trimmed = typeof body === 'string' ? body.trim() : '';
  if (trimmed.length > MAX_BODY_LENGTH) {
    throw new ServiceError(
      400,
      `body must not exceed ${MAX_BODY_LENGTH} characters`,
    );
  }
  return trimmed;
}

function validateAttachment(attachment) {
  if (attachment === undefined || attachment === null) return null;
  if (
    typeof attachment !== 'object'
    || !ALLOWED_ATTACHMENT_TYPES.has(attachment.mimeType)
    || typeof attachment.fileName !== 'string'
    || typeof attachment.data !== 'string'
    || attachment.data.length === 0
    || attachment.data.length % 4 !== 0
    || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(attachment.data)
  ) {
    throw new ServiceError(400, 'attachment must be a supported image, GIF, or audio clip');
  }

  const data = Buffer.from(attachment.data, 'base64');
  if (
    data.length === 0
    || data.length > MAX_ATTACHMENT_BYTES
    || data.toString('base64') !== attachment.data
  ) {
    throw new ServiceError(400, 'attachment must be a valid image no larger than 5 MB');
  }

  const isPng = data.length >= 8
    && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const isJpeg = data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  const isGif = data.length >= 6
    && ['GIF87a', 'GIF89a'].includes(data.subarray(0, 6).toString('ascii'));
  const isWebp = data.length >= 12
    && data.subarray(0, 4).toString('ascii') === 'RIFF'
    && data.subarray(8, 12).toString('ascii') === 'WEBP';
  const isWebm = data.length >= 4
    && data.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  const isOgg = data.length >= 4 && data.subarray(0, 4).toString('ascii') === 'OggS';
  const isWav = data.length >= 12
    && data.subarray(0, 4).toString('ascii') === 'RIFF'
    && data.subarray(8, 12).toString('ascii') === 'WAVE';
  const isMp4 = data.length >= 12 && data.subarray(4, 8).toString('ascii') === 'ftyp';
  const isMpeg = data.length >= 3 && (
    data.subarray(0, 3).toString('ascii') === 'ID3'
    || (data[0] === 0xff && (data[1] & 0xe0) === 0xe0)
  );
  const signatures = {
    'audio/mp4': isMp4,
    'audio/mpeg': isMpeg,
    'audio/ogg': isOgg,
    'audio/wav': isWav,
    'audio/webm': isWebm,
    'image/gif': isGif,
    'image/jpeg': isJpeg,
    'image/png': isPng,
    'image/webp': isWebp,
  };
  if (!signatures[attachment.mimeType]) {
    throw new ServiceError(400, 'attachment content does not match its image type');
  }

  const fileName = attachment.fileName
    .replace(/[\/\\\u0000-\u001f\u007f]/g, '_')
    .trim()
    .slice(0, 120);
  return { mimeType: attachment.mimeType, fileName: fileName || 'image', data: attachment.data };
}

function validatePoll(poll, question, attachment) {
  if (poll === undefined || poll === null) return null;
  if (typeof poll !== 'object' || Array.isArray(poll) || attachment) {
    throw new ServiceError(400, 'poll must be a JSON object and cannot include an attachment');
  }
  if (!question || question.length > 200) {
    throw new ServiceError(400, 'poll question must be between 1 and 200 characters');
  }
  if (!Array.isArray(poll.options) || poll.options.length < 2 || poll.options.length > 6) {
    throw new ServiceError(400, 'polls must have between 2 and 6 options');
  }
  const options = poll.options.map((option) => (
    typeof option === 'string' ? option.trim() : ''
  ));
  if (options.some((option) => option.length === 0 || option.length > 80)) {
    throw new ServiceError(400, 'poll options must be between 1 and 80 characters');
  }
  if (new Set(options.map((option) => option.toLocaleLowerCase())).size !== options.length) {
    throw new ServiceError(400, 'poll options must be unique');
  }
  return { options };
}

// Enforces the contract rule: exactly one of recipient_id / group_id must be set.
// Both null or both set is rejected.
function validateExactlyOneTarget(recipientId, groupId) {
  const hasRecipient = recipientId !== null && recipientId !== undefined;
  const hasGroup = groupId !== null && groupId !== undefined;
  if (hasRecipient === hasGroup) {
    throw new ServiceError(400, 'exactly one of recipient_id or group_id is required');
  }
}

// Sends and persists a message. Returns { message, created }.
// - senderId is taken from the authenticated JWT, never from the client payload.
// - Validates uuid, body, exactly-one-target, recipient existence, group membership.
// - Delegates to messagesRepo.insertIfNew() which dedupes by uuid (UNIQUE constraint).
export async function sendMessage(senderId, {
  uuid,
  recipient_id,
  group_id,
  body,
  sent_at,
  attachment: rawAttachment,
  poll: rawPoll,
}) {
  requirePositiveInteger(senderId, 'senderId');
  requireNonEmptyString(uuid, 'uuid');
  const validatedBody = validateBody(body);
  const attachment = validateAttachment(rawAttachment);
  const poll = validatePoll(rawPoll, validatedBody, attachment);
  if (!validatedBody && !attachment && !poll) {
    throw new ServiceError(400, 'body or attachment is required');
  }
  validateExactlyOneTarget(recipient_id, group_id);

  // For direct messages, verify the recipient actually exists.
  if (recipient_id !== null && recipient_id !== undefined) {
    const recipientId = requirePositiveInteger(recipient_id, 'recipient_id');
    if (!findById(recipientId)) {
      throw new ServiceError(400, 'recipient does not exist');
    }
  }

  // For group messages, verify the sender is a member of that group.
  if (group_id !== null && group_id !== undefined) {
    const groupId = requirePositiveInteger(group_id, 'group_id');
    if (!isMember(groupId, senderId)) {
      throw new ServiceError(403, 'you are not a member of this group');
    }
  }

  return insertIfNew({
    uuid,
    sender_id: senderId,
    recipient_id: recipient_id ?? null,
    group_id: group_id ?? null,
    body: validatedBody,
    sent_at: requireNonEmptyString(sent_at, 'sent_at'),
    attachment,
    poll,
  });
}

// Returns messages visible to a user with seq greater than afterSeq, in ascending seq order.
// Used by the client's sync/catch-up path after reconnect.
export async function syncForUser(userId, afterSeq, limit) {
  requirePositiveInteger(userId, 'userId');
  const cursor = requireNonNegativeInteger(afterSeq, 'afterSeq');
  const pageSize = requireNonNegativeInteger(limit, 'limit', 100);
  return getAfterForUser(userId, cursor, pageSize);
}

export async function deleteMessageForUser(userId, seq) {
  requirePositiveInteger(userId, 'userId');
  const messageSeq = requirePositiveInteger(seq, 'seq');
  const result = deleteForUser(messageSeq, userId);
  if (result.error === 'not_found') {
    throw new ServiceError(404, 'Message not found');
  }
  if (result.error === 'forbidden') {
    throw new ServiceError(403, 'Only the sender can delete this message');
  }
  return result.message;
}

export async function syncDeletionsForUser(userId, afterId, limit = 100) {
  requirePositiveInteger(userId, 'userId');
  const cursor = requireNonNegativeInteger(afterId, 'afterId');
  const pageSize = requireNonNegativeInteger(limit, 'limit', 100);
  return getDeletionsForUser(userId, cursor, pageSize);
}

function mapPollError(error) {
  if (error === 'not_found') throw new ServiceError(404, 'Message not found');
  if (error === 'forbidden') throw new ServiceError(403, 'You are not a member of this conversation');
  if (error === 'not_creator') throw new ServiceError(403, 'Only the poll creator can close it');
  if (error === 'poll_not_found') throw new ServiceError(404, 'Poll not found');
  if (error === 'poll_closed') throw new ServiceError(409, 'This poll is closed');
  if (error === 'invalid_option') throw new ServiceError(400, 'Choose a valid poll option');
}

export async function voteOnPoll(userId, seq, optionIndex) {
  requirePositiveInteger(userId, 'userId');
  const messageSeq = requirePositiveInteger(seq, 'seq');
  const index = requireNonNegativeInteger(optionIndex, 'optionIndex');
  const result = voteForPoll(messageSeq, userId, index);
  if (result.error) mapPollError(result.error);
  return result.message;
}

export async function closePoll(userId, seq) {
  requirePositiveInteger(userId, 'userId');
  const messageSeq = requirePositiveInteger(seq, 'seq');
  const result = closePollForUser(messageSeq, userId);
  if (result.error) mapPollError(result.error);
  return result.message;
}

export async function setMessagePinned(userId, seq, pinned) {
  requirePositiveInteger(userId, 'userId');
  const messageSeq = requirePositiveInteger(seq, 'seq');
  const result = setPinForUser(messageSeq, userId, pinned);
  if (result.error === 'not_found') throw new ServiceError(404, 'Message not found');
  if (result.error === 'forbidden') {
    throw new ServiceError(403, 'You are not a member of this conversation');
  }
  return result.message;
}

export async function listPinnedMessages(userId, { withUser = null, groupId = null } = {}) {
  requirePositiveInteger(userId, 'userId');
  const hasUser = withUser !== null && withUser !== undefined;
  const hasGroup = groupId !== null && groupId !== undefined;
  validateExactlyOneTarget(hasUser ? withUser : null, hasGroup ? groupId : null);

  if (hasUser) {
    const peerId = requirePositiveInteger(withUser, 'with');
    if (!findById(peerId)) throw new ServiceError(404, 'User not found');
    return getPinnedForConversation(userId, { withUser: peerId });
  }

  const parsedGroupId = requirePositiveInteger(groupId, 'group');
  if (!isMember(parsedGroupId, userId)) {
    throw new ServiceError(403, 'You are not a member of this group');
  }
  return getPinnedForConversation(userId, { groupId: parsedGroupId });
}

export async function searchMessages(userId, query, { withUser = null, groupId = null } = {}) {
  requirePositiveInteger(userId, 'userId');
  if ((withUser === null) === (groupId === null)) {
    throw new ServiceError(400, 'Provide exactly one of with or group');
  }
  const searchTerm = requireNonEmptyString(query, 'q');
  if (searchTerm.length > 100) {
    throw new ServiceError(400, 'Search text must be 100 characters or fewer');
  }

  if (withUser !== null) {
    const peerId = requirePositiveInteger(withUser, 'with');
    if (peerId === userId || !findById(peerId)) {
      throw new ServiceError(404, 'User not found');
    }
    return searchForUser(userId, searchTerm, { withUser: peerId });
  }

  const parsedGroupId = requirePositiveInteger(groupId, 'group');
  if (!isMember(parsedGroupId, userId)) {
    throw new ServiceError(403, 'You are not a member of this group');
  }
  return searchForUser(userId, searchTerm, { groupId: parsedGroupId });
}

export async function setMessageReaction(userId, seq, emoji, active) {
  requirePositiveInteger(userId, 'userId');
  const messageSeq = requirePositiveInteger(seq, 'seq');
  if (!ALLOWED_REACTIONS.has(emoji)) {
    throw new ServiceError(400, 'Choose a supported emoji reaction');
  }
  if (typeof active !== 'boolean') {
    throw new ServiceError(400, 'active must be a boolean');
  }

  const result = setReactionForUser(messageSeq, userId, emoji, active);
  if (result.error === 'not_found') {
    throw new ServiceError(404, 'Message not found');
  }
  if (result.error === 'deleted') {
    throw new ServiceError(409, 'Deleted messages cannot be reacted to');
  }
  return result.message;
}

export async function markConversationRead(userId, {
  withUser = null,
  groupId = null,
} = {}, seq) {
  requirePositiveInteger(userId, 'userId');
  const cursor = requireNonNegativeInteger(seq, 'seq');
  if ((withUser === null) === (groupId === null)) {
    throw new ServiceError(400, 'Provide exactly one of with or group');
  }

  let conversation;
  if (withUser !== null) {
    const peerId = requirePositiveInteger(withUser, 'with');
    if (peerId === userId || !findById(peerId)) {
      throw new ServiceError(404, 'User not found');
    }
    conversation = { withUser: peerId };
  } else {
    const parsedGroupId = requirePositiveInteger(groupId, 'group');
    if (!isMember(parsedGroupId, userId)) {
      throw new ServiceError(403, 'You are not a member of this group');
    }
    conversation = { groupId: parsedGroupId };
  }

  const result = setReadCursorForUser(userId, cursor, conversation);
  if (result.error === 'message_not_found') {
    throw new ServiceError(400, 'Read cursor must refer to a message in this conversation');
  }
  return result;
}

export async function listReadReceipts(userId, {
  withUser = null,
  groupId = null,
} = {}) {
  requirePositiveInteger(userId, 'userId');
  if ((withUser === null) === (groupId === null)) {
    throw new ServiceError(400, 'Provide exactly one of with or group');
  }
  if (withUser !== null) {
    const peerId = requirePositiveInteger(withUser, 'with');
    if (peerId === userId || !findById(peerId)) {
      throw new ServiceError(404, 'User not found');
    }
    return getReadCursorsForConversation(userId, { withUser: peerId });
  }

  const parsedGroupId = requirePositiveInteger(groupId, 'group');
  if (!isMember(parsedGroupId, userId)) {
    throw new ServiceError(403, 'You are not a member of this group');
  }
  return getReadCursorsForConversation(userId, { groupId: parsedGroupId });
}
