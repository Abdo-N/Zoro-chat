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
    m.created_at,
    a.mime_type AS attachment_mime_type,
    a.file_name AS attachment_file_name,
    a.data AS attachment_data
  FROM messages AS m
  JOIN users AS u ON u.id = m.sender_id
  LEFT JOIN message_attachments AS a ON a.message_seq = m.seq
`;

const insertStatement = db.prepare(`
  INSERT OR IGNORE INTO messages (
    uuid, sender_id, recipient_id, group_id, body, sent_at
  ) VALUES (
    @uuid, @sender_id, @recipient_id, @group_id, @body, @sent_at
  )
`);

const byUuidStatement = db.prepare(`${messageSelect} WHERE m.uuid = ?`);
const insertAttachmentStatement = db.prepare(`
  INSERT INTO message_attachments (message_seq, mime_type, file_name, data)
  VALUES (?, ?, ?, ?)
`);

function publicMessage(row) {
  if (!row) return null;

  const {
    attachment_mime_type: mimeType,
    attachment_file_name: fileName,
    attachment_data: data,
    ...message
  } = row;

  if (mimeType && fileName && data) {
    message.attachment = {
      mimeType,
      fileName,
      data: Buffer.from(data).toString('base64'),
    };
  }

  return message;
}

const insertIfNewTransaction = db.transaction((row) => {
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

  if (result.changes === 1 && row.attachment) {
    insertAttachmentStatement.run(
      message.seq,
      row.attachment.mimeType,
      row.attachment.fileName,
      Buffer.from(row.attachment.data, 'base64'),
    );
  }

  return { message: publicMessage(byUuidStatement.get(row.uuid)), created: result.changes === 1 };
});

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
  return insertIfNewTransaction(row);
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
  `).all(cursor, userId, userId, userId, pageSize).map(publicMessage);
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
    messages: rows.slice(0, pageSize).map(publicMessage),
    hasMore: rows.length > pageSize,
  };
}