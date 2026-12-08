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
    d.id AS deletion_event_id,
    d.deleted_by,
    d.deleted_at,
    p.message_seq AS poll_message_seq,
    p.closed_at AS poll_closed_at,
    pin.pinned_by,
    pin.pinned_at,
    CASE WHEN d.message_seq IS NULL THEN a.mime_type END AS attachment_mime_type,
    CASE WHEN d.message_seq IS NULL THEN a.file_name END AS attachment_file_name,
    CASE WHEN d.message_seq IS NULL THEN a.data END AS attachment_data
  FROM messages AS m
  JOIN users AS u ON u.id = m.sender_id
  LEFT JOIN message_attachments AS a ON a.message_seq = m.seq
  LEFT JOIN message_deletions AS d ON d.message_seq = m.seq
  LEFT JOIN message_polls AS p ON p.message_seq = m.seq
  LEFT JOIN message_pins AS pin ON pin.message_seq = m.seq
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
const insertPollStatement = db.prepare(`
  INSERT INTO message_polls (message_seq) VALUES (?)
`);
const insertPollOptionStatement = db.prepare(`
  INSERT INTO message_poll_options (message_seq, option_index, label)
  VALUES (?, ?, ?)
`);
const deleteMessageForUserTransaction = db.transaction((seq, userId) => {
  const row = db.prepare(`
    SELECT m.seq, m.sender_id
    FROM messages AS m
    WHERE m.seq = ?
      AND (
        m.sender_id = ?
        OR m.recipient_id = ?
        OR EXISTS (
          SELECT 1
          FROM group_members AS gm
          WHERE gm.group_id = m.group_id AND gm.user_id = ?
        )
      )
  `).get(seq, userId, userId, userId);

  if (!row) return { error: 'not_found' };
  if (row.sender_id !== userId) return { error: 'forbidden' };

  db.prepare(`
    INSERT OR IGNORE INTO message_deletions (message_seq, deleted_by)
    VALUES (?, ?)
  `).run(seq, userId);
  db.prepare('UPDATE messages SET body = ? WHERE seq = ?').run('', seq);
  db.prepare('DELETE FROM message_attachments WHERE message_seq = ?').run(seq);
  db.prepare('DELETE FROM message_polls WHERE message_seq = ?').run(seq);
  db.prepare('DELETE FROM message_pins WHERE message_seq = ?').run(seq);
  db.prepare('DELETE FROM message_reactions WHERE message_seq = ?').run(seq);

  return {
    message: publicMessage(db.prepare(`${messageSelect} WHERE m.seq = ?`).get(seq), userId),
  };
});

function getPoll(messageSeq, userId) {
  const options = db.prepare(`
    SELECT o.option_index, o.label, COUNT(v.user_id) AS votes
    FROM message_poll_options AS o
    LEFT JOIN message_poll_votes AS v
      ON v.message_seq = o.message_seq AND v.option_index = o.option_index
    WHERE o.message_seq = ?
    GROUP BY o.option_index
    ORDER BY o.option_index
  `).all(messageSeq).map(({ option_index, label, votes }) => ({
    index: option_index,
    label,
    votes,
  }));
  const myVote = userId === null
    ? null
    : db.prepare(`
      SELECT option_index
      FROM message_poll_votes
      WHERE message_seq = ? AND user_id = ?
    `).get(messageSeq, userId)?.option_index ?? null;

  return { options, myVote };
}

function getReactions(messageSeq, userId) {
  return db.prepare(`
    SELECT emoji, COUNT(*) AS count,
      COALESCE(MAX(user_id = ?), 0) AS reacted
    FROM message_reactions
    WHERE message_seq = ?
    GROUP BY emoji
    ORDER BY emoji
  `).all(userId, messageSeq).map((reaction) => ({
    emoji: reaction.emoji,
    count: reaction.count,
    reacted: Boolean(reaction.reacted),
  }));
}

function publicMessage(row, userId = null) {
  if (!row) return null;

  const {
    deletion_event_id: deletionId,
    poll_message_seq: pollMessageSeq,
    poll_closed_at: pollClosedAt,
    pinned_by: pinnedBy,
    pinned_at: pinnedAt,
    attachment_mime_type: mimeType,
    attachment_file_name: fileName,
    attachment_data: data,
    ...message
  } = row;

  message.deleted = row.deleted_at !== null;
  if (message.deleted) message.deletion_id = deletionId;
  message.reactions = message.deleted ? [] : getReactions(row.seq, userId);
  if (pollMessageSeq !== null) {
    message.poll = {
      ...getPoll(pollMessageSeq, userId),
      closed: pollClosedAt !== null,
    };
  }
  if (pinnedBy !== null) {
    message.pinned = { pinned_by: pinnedBy, pinned_at: pinnedAt };
  }
  if (!message.deleted && mimeType && fileName && data) {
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

  if (result.changes === 1 && row.poll) {
    insertPollStatement.run(message.seq);
    row.poll.options.forEach((option, optionIndex) => {
      insertPollOptionStatement.run(message.seq, optionIndex, option);
    });
  }

  return {
    message: publicMessage(byUuidStatement.get(row.uuid), row.sender_id),
    created: result.changes === 1,
  };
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

export function deleteForUser(seq, userId) {
  return deleteMessageForUserTransaction(seq, userId);
}

export function getDeletionsForUser(userId, afterId = 0, limit = 100) {
  const cursor = requireNonNegativeInteger(afterId, 'afterId');
  const pageSize = boundedLimit(limit, 100, 100);
  const rows = db.prepare(`
    ${messageSelect}
    WHERE d.id > ?
      AND (
        m.sender_id = ?
        OR m.recipient_id = ?
        OR EXISTS (
          SELECT 1
          FROM group_members AS gm
          WHERE gm.group_id = m.group_id AND gm.user_id = ?
        )
      )
    ORDER BY d.id ASC
    LIMIT ?
  `).all(cursor, userId, userId, userId, pageSize);
  const globalCursor = db.prepare(`
    SELECT COALESCE(MAX(id), ?) AS cursor
    FROM message_deletions
  `).get(cursor).cursor;

  return {
    messages: rows.map((row) => publicMessage(row, userId)),
    nextCursor: rows.length === pageSize
      ? rows.at(-1).deletion_event_id
      : globalCursor,
  };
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
  `).all(cursor, userId, userId, userId, pageSize)
    .map((row) => publicMessage(row, userId));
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
    messages: rows.slice(0, pageSize).map((row) => publicMessage(row, userId)),
    hasMore: rows.length > pageSize,
  };
}

export function searchForUser(userId, query, { withUser = null, groupId = null }, limit = 50) {
  if ((withUser === null) === (groupId === null)) {
    throw new TypeError('Exactly one of withUser or groupId is required');
  }
  const pageSize = boundedLimit(limit, 50, 50);
  const targetClause = groupId === null
    ? '((m.sender_id = @userId AND m.recipient_id = @withUser) OR (m.sender_id = @withUser AND m.recipient_id = @userId))'
    : 'm.group_id = @groupId';

  return db.prepare(`
    ${messageSelect}
    WHERE ${targetClause}
      AND d.message_seq IS NULL
      AND length(trim(m.body)) > 0
      AND instr(lower(m.body), lower(@query)) > 0
    ORDER BY m.seq DESC
    LIMIT @limit
  `).all({ userId, withUser, groupId, query, limit: pageSize })
    .map((row) => publicMessage(row, userId));
}

const setReadCursorTransaction = db.transaction((userId, seq, conversationKey, withUser, groupId) => {
  if (seq > 0) {
    const targetClause = groupId === null
      ? '((sender_id = @userId AND recipient_id = @withUser) OR (sender_id = @withUser AND recipient_id = @userId))'
      : 'group_id = @groupId';
    const message = db.prepare(`
      SELECT seq FROM messages
      WHERE seq = @seq AND ${targetClause}
    `).get({ userId, seq, withUser, groupId });
    if (!message) return { error: 'message_not_found' };
  }

  db.prepare(`
    INSERT INTO message_read_cursors (user_id, conversation_key, last_read_seq)
    VALUES (?, ?, ?)
    ON CONFLICT(user_id, conversation_key)
    DO UPDATE SET
      last_read_seq = MAX(last_read_seq, excluded.last_read_seq),
      updated_at = datetime('now')
  `).run(userId, conversationKey, seq);

  return {
    lastReadSeq: db.prepare(`
      SELECT last_read_seq FROM message_read_cursors
      WHERE user_id = ? AND conversation_key = ?
    `).get(userId, conversationKey).last_read_seq,
  };
});

export function setReadCursorForUser(userId, seq, { withUser = null, groupId = null }) {
  if ((withUser === null) === (groupId === null)) {
    throw new TypeError('Exactly one of withUser or groupId is required');
  }
  const conversationKey = groupId === null ? `user:${withUser}` : `group:${groupId}`;
  return setReadCursorTransaction(userId, seq, conversationKey, withUser, groupId);
}

export function getReadCursorsForConversation(userId, { withUser = null, groupId = null }) {
  if ((withUser === null) === (groupId === null)) {
    throw new TypeError('Exactly one of withUser or groupId is required');
  }
  if (groupId === null) {
    const cursor = db.prepare(`
      SELECT last_read_seq FROM message_read_cursors
      WHERE user_id = ? AND conversation_key = ?
    `).get(withUser, `user:${userId}`);
    return cursor ? [{ userId: withUser, lastReadSeq: cursor.last_read_seq }] : [];
  }

  return db.prepare(`
    SELECT u.id AS userId, u.username,
      COALESCE(r.last_read_seq, 0) AS lastReadSeq
    FROM group_members AS gm
    JOIN users AS u ON u.id = gm.user_id
    LEFT JOIN message_read_cursors AS r
      ON r.user_id = gm.user_id AND r.conversation_key = ?
    WHERE gm.group_id = ? AND gm.user_id != ?
    ORDER BY u.username
  `).all(`group:${groupId}`, groupId, userId);
}

function visibleMessage(seq, userId) {
  return db.prepare(`
    SELECT m.seq, m.sender_id, p.message_seq AS poll_message_seq, p.closed_at,
      d.message_seq AS deleted_message_seq
    FROM messages AS m
    LEFT JOIN message_polls AS p ON p.message_seq = m.seq
    LEFT JOIN message_deletions AS d ON d.message_seq = m.seq
    WHERE m.seq = ?
      AND (
        m.sender_id = ?
        OR m.recipient_id = ?
        OR EXISTS (
          SELECT 1
          FROM group_members AS gm
          WHERE gm.group_id = m.group_id AND gm.user_id = ?
        )
      )
  `).get(seq, userId, userId, userId);
}

function fullPublicMessage(seq, userId) {
  return publicMessage(db.prepare(`${messageSelect} WHERE m.seq = ?`).get(seq), userId);
}

const voteForPollTransaction = db.transaction((seq, userId, optionIndex) => {
  const message = visibleMessage(seq, userId);
  if (!message) return { error: 'not_found' };
  if (message.poll_message_seq === null) return { error: 'poll_not_found' };
  if (message.closed_at !== null) return { error: 'poll_closed' };
  if (!db.prepare(`
    SELECT 1 FROM message_poll_options
    WHERE message_seq = ? AND option_index = ?
  `).get(seq, optionIndex)) {
    return { error: 'invalid_option' };
  }

  db.prepare(`
    INSERT INTO message_poll_votes (message_seq, user_id, option_index)
    VALUES (?, ?, ?)
    ON CONFLICT(message_seq, user_id)
    DO UPDATE SET option_index = excluded.option_index, voted_at = datetime('now')
  `).run(seq, userId, optionIndex);
  return { message: fullPublicMessage(seq, userId) };
});

export function voteForPoll(seq, userId, optionIndex) {
  return voteForPollTransaction(seq, userId, optionIndex);
}

const closePollTransaction = db.transaction((seq, userId) => {
  const message = visibleMessage(seq, userId);
  if (!message) return { error: 'not_found' };
  if (message.poll_message_seq === null) return { error: 'poll_not_found' };
  if (message.sender_id !== userId) return { error: 'not_creator' };

  db.prepare(`
    UPDATE message_polls
    SET closed_at = COALESCE(closed_at, datetime('now'))
    WHERE message_seq = ?
  `).run(seq);
  return { message: fullPublicMessage(seq, userId) };
});

export function closePollForUser(seq, userId) {
  return closePollTransaction(seq, userId);
}

const setPinTransaction = db.transaction((seq, userId, pinned) => {
  if (!visibleMessage(seq, userId)) return { error: 'not_found' };
  if (pinned) {
    db.prepare(`
      INSERT OR IGNORE INTO message_pins (message_seq, pinned_by)
      VALUES (?, ?)
    `).run(seq, userId);
  } else {
    db.prepare('DELETE FROM message_pins WHERE message_seq = ?').run(seq);
  }
  return { message: fullPublicMessage(seq, userId) };
});

export function setPinForUser(seq, userId, pinned) {
  return setPinTransaction(seq, userId, pinned);
}

const setReactionTransaction = db.transaction((seq, userId, emoji, active) => {
  const message = visibleMessage(seq, userId);
  if (!message) return { error: 'not_found' };
  if (message.deleted_message_seq !== null) return { error: 'deleted' };

  if (active) {
    db.prepare(`
      INSERT OR IGNORE INTO message_reactions (message_seq, user_id, emoji)
      VALUES (?, ?, ?)
    `).run(seq, userId, emoji);
  } else {
    db.prepare(`
      DELETE FROM message_reactions
      WHERE message_seq = ? AND user_id = ? AND emoji = ?
    `).run(seq, userId, emoji);
  }
  return { message: fullPublicMessage(seq, userId) };
});

export function setReactionForUser(seq, userId, emoji, active) {
  return setReactionTransaction(seq, userId, emoji, active);
}

export function getPinnedForConversation(userId, { withUser = null, groupId = null }) {
  if ((withUser === null) === (groupId === null)) {
    throw new TypeError('Exactly one of withUser or groupId is required');
  }
  const targetClause = groupId === null
    ? '((m.sender_id = @userId AND m.recipient_id = @withUser) OR (m.sender_id = @withUser AND m.recipient_id = @userId))'
    : 'm.group_id = @groupId';
  return db.prepare(`
    ${messageSelect}
    WHERE pin.message_seq IS NOT NULL AND ${targetClause}
    ORDER BY pin.pinned_at DESC, m.seq DESC
  `).all({ userId, withUser, groupId }).map((row) => publicMessage(row, userId));
}