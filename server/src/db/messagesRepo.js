import { config } from '../config.js';
import { db } from './index.js';

const messageSelect = `
  SELECT
    m.seq,
    m.uuid,
    m.sender_id,
    u.username AS sender_name,
    m.recipient_id,
    m.group_id,
    m.body,
    m.sent_at,
    m.created_at
  FROM messages AS m
  JOIN users AS u ON u.id = m.sender_id
`;

const insertStatement = db.prepare(`
  INSERT OR IGNORE INTO messages (
    uuid, sender_id, recipient_id, group_id, body, sent_at
  ) VALUES (
    @uuid, @sender_id, @recipient_id, @group_id, @body, @sent_at
  )
`);

const byUuidStatement = db.prepare(`${messageSelect} WHERE m.uuid = ?`);

function boundedLimit(value, fallback, maximum) {
  if (value === undefined || value === null) return fallback;
  const limit = Number(value);
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new RangeError('limit must be a positive integer');
  }
  return Math.min(limit, maximum);
}

function requireNonNegativeInteger(value, name) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) {
    throw new RangeError(`${name} must be a non-negative integer`);
  }
  return number;
}

export function insertIfNew(row) {
  const result = insertStatement.run({
    uuid: row.uuid,
    sender_id: row.sender_id,
    recipient_id: row.recipient_id ?? null,
    group_id: row.group_id ?? null,
    body: row.body,
    sent_at: row.sent_at,
  });
  const message = byUuidStatement.get(row.uuid);

  if (!message) {
    throw new Error('Message insert did not produce a readable row');
  }

  return { message, created: result.changes === 1 };
}

export function getAfterForUser(userId, afterSeq = 0, limit = config.messagePageLimit) {
  const cursor = requireNonNegativeInteger(afterSeq, 'afterSeq');
  const pageSize = boundedLimit(limit, config.messagePageLimit, config.messagePageLimit);

  return db.prepare(`
    ${messageSelect}
    WHERE m.seq > ?
      AND (
        m.sender_id = ?
        OR m.recipient_id = ?
        OR EXISTS (
          SELECT 1
          FROM group_members AS gm
          WHERE gm.group_id = m.group_id AND gm.user_id = ?
        )
      )
    ORDER BY m.seq ASC
    LIMIT ?
  `).all(cursor, userId, userId, userId, pageSize);
}

export function getHistory({
  userId,
  withUser = null,
  groupId = null,
  beforeSeq = null,
  limit = config.historyPageLimit,
}) {
  if ((withUser === null) === (groupId === null)) {
    throw new TypeError('Exactly one of withUser or groupId is required');
  }

  const pageSize = boundedLimit(limit, config.historyPageLimit, config.historyPageLimit);
  const cursor = beforeSeq === null
    ? null
    : requireNonNegativeInteger(beforeSeq, 'beforeSeq');
  const targetClause = groupId === null
    ? '((m.sender_id = @userId AND m.recipient_id = @withUser) OR (m.sender_id = @withUser AND m.recipient_id = @userId))'
    : 'm.group_id = @groupId';
  const cursorClause = cursor === null ? '' : 'AND m.seq < @beforeSeq';

  const rows = db.prepare(`
    ${messageSelect}
    WHERE ${targetClause}
      ${cursorClause}
    ORDER BY m.seq DESC
    LIMIT @limit
  `).all({
    userId,
    withUser,
    groupId,
    beforeSeq: cursor,
    limit: pageSize + 1,
  });

  return {
    messages: rows.slice(0, pageSize),
    hasMore: rows.length > pageSize,
  };
}