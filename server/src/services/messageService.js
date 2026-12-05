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
  const trimmed = String(body ?? '').trim();
  if (trimmed.length < 1 || trimmed.length > MAX_BODY_LENGTH) {
    throw new ServiceError(
      400,
      `body must be between 1 and ${MAX_BODY_LENGTH} characters`,
    );
  }
  return trimmed;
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
export async function sendMessage(senderId, { uuid, recipient_id, group_id, body, sent_at }) {
  requirePositiveInteger(senderId, 'senderId');
  requireNonEmptyString(uuid, 'uuid');
  const validatedBody = validateBody(body);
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
