import { findById } from '../db/usersRepo.js';
import { isMember } from '../db/groupsRepo.js';
import { insertIfNew, getAfterForUser } from '../db/messagesRepo.js';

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
const MAX_ATTACHMENT_BYTES = 700 * 1024;
const ALLOWED_ATTACHMENT_TYPES = new Set([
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
    throw new ServiceError(400, 'attachment must be a supported image or GIF');
  }

  const data = Buffer.from(attachment.data, 'base64');
  if (
    data.length === 0
    || data.length > MAX_ATTACHMENT_BYTES
    || data.toString('base64') !== attachment.data
  ) {
    throw new ServiceError(400, 'attachment must be a valid image no larger than 700 KB');
  }

  const isPng = data.length >= 8
    && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const isJpeg = data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  const isGif = data.length >= 6
    && ['GIF87a', 'GIF89a'].includes(data.subarray(0, 6).toString('ascii'));
  const isWebp = data.length >= 12
    && data.subarray(0, 4).toString('ascii') === 'RIFF'
    && data.subarray(8, 12).toString('ascii') === 'WEBP';
  const signatures = {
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
}) {
  requirePositiveInteger(senderId, 'senderId');
  requireNonEmptyString(uuid, 'uuid');
  const validatedBody = validateBody(body);
  const attachment = validateAttachment(rawAttachment);
  if (!validatedBody && !attachment) {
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
