import { Router } from 'express';
import { config } from '../config.js';

function parseInteger(value, { fallback, minimum = 0, name }) {
  if (value === undefined && fallback !== undefined) return fallback;
  if (
    (typeof value !== 'string' && typeof value !== 'number')
    || (typeof value === 'string' && value.trim() === '')
  ) {
    throw Object.assign(new Error(`${name} must be an integer`), { status: 400 });
  }

  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) {
    throw Object.assign(new Error(`${name} must be an integer greater than or equal to ${minimum}`), {
      status: 400,
    });
  }
  return parsed;
}

function apiError(status, message) {
  return Object.assign(new Error(message), { status });
}

export function createMessagesRouter({
  requireAuth,
  messageService,
  messagesRepo,
  usersRepo,
  groupsRepo,
  metrics,
  messageEvents,
}) {
  if (typeof requireAuth !== 'function') {
    throw new TypeError('requireAuth middleware is required');
  }
  if (typeof messageService?.sendMessage !== 'function' ||
      typeof messageService?.syncForUser !== 'function' ||
      typeof messageService?.deleteMessageForUser !== 'function' ||
      typeof messageService?.syncDeletionsForUser !== 'function' ||
      typeof messageService?.voteOnPoll !== 'function' ||
      typeof messageService?.closePoll !== 'function' ||
      typeof messageService?.setMessagePinned !== 'function' ||
      typeof messageService?.listPinnedMessages !== 'function' ||
      typeof messageService?.searchMessages !== 'function' ||
      typeof messageService?.setMessageReaction !== 'function' ||
      typeof messageService?.markConversationRead !== 'function' ||
      typeof messageService?.listReadReceipts !== 'function') {
    throw new TypeError('Message service send, sync, and delete methods are required');
  }
  if (typeof messagesRepo?.getHistory !== 'function' ||
      typeof messagesRepo?.getPinnedForConversation !== 'function' ||
      typeof usersRepo?.findById !== 'function' ||
      typeof groupsRepo?.isMember !== 'function' ||
      typeof metrics?.restRequest !== 'function' ||
      typeof metrics?.messageStored !== 'function' ||
      typeof messageEvents?.notifyMessageCreated !== 'function' ||
      typeof messageEvents?.notifyMessageDeleted !== 'function' ||
      typeof messageEvents?.notifyMessageUpdated !== 'function') {
    throw new TypeError('Message REST route dependencies are incomplete');
  }

  const router = Router();

  router.use((req, res, next) => {
    const bytesIn = Number(req.get('content-length')) || 0;
    res.once('finish', () => {
      const bytesOut = Number(res.getHeader('content-length')) || 0;
      metrics.restRequest(bytesIn, bytesOut);
    });
    next();
  });
  router.use(requireAuth);

  router.post('/messages', async (req, res) => {
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw apiError(400, 'A JSON message object is required');
    }

    const payload = {
      uuid: body.uuid,
      recipient_id: body.recipient_id ?? null,
      group_id: body.group_id ?? null,
      body: body.body,
      sent_at: body.sent_at,
      attachment: body.attachment ?? null,
      poll: body.poll ?? null,
    };
    const result = await messageService.sendMessage(req.user.id, payload);
    if (result.created) {
      metrics.messageStored('rest');
      messageEvents.notifyMessageCreated(result.message);
    }
    res.status(result.created ? 201 : 200).json({ message: result.message });
  });

  router.delete('/messages/:seq', async (req, res) => {
    const seq = parseInteger(req.params.seq, {
      minimum: 1,
      name: 'seq',
    });
    const message = await messageService.deleteMessageForUser(req.user.id, seq);
    messageEvents.notifyMessageDeleted(message);
    res.json({ message });
  });

  router.post('/messages/:seq/polls/votes', async (req, res) => {
    const seq = parseInteger(req.params.seq, { minimum: 1, name: 'seq' });
    const optionIndex = parseInteger(String(req.body?.option_index), {
      minimum: 0,
      name: 'option_index',
    });
    const message = await messageService.voteOnPoll(req.user.id, seq, optionIndex);
    messageEvents.notifyMessageUpdated(message);
    res.json({ message });
  });

  router.post('/messages/:seq/polls/close', async (req, res) => {
    const seq = parseInteger(req.params.seq, { minimum: 1, name: 'seq' });
    const message = await messageService.closePoll(req.user.id, seq);
    messageEvents.notifyMessageUpdated(message);
    res.json({ message });
  });

  router.post('/messages/:seq/reactions', async (req, res) => {
    const seq = parseInteger(req.params.seq, { minimum: 1, name: 'seq' });
    const message = await messageService.setMessageReaction(
      req.user.id,
      seq,
      req.body?.emoji,
      req.body?.active,
    );
    messageEvents.notifyMessageUpdated(message);
    res.json({ message });
  });

  router.post('/messages/:seq/pin', async (req, res) => {
    const seq = parseInteger(req.params.seq, { minimum: 1, name: 'seq' });
    const message = await messageService.setMessagePinned(req.user.id, seq, true);
    messageEvents.notifyMessageUpdated(message);
    res.json({ message });
  });

  router.delete('/messages/:seq/pin', async (req, res) => {
    const seq = parseInteger(req.params.seq, { minimum: 1, name: 'seq' });
    const message = await messageService.setMessagePinned(req.user.id, seq, false);
    messageEvents.notifyMessageUpdated(message);
    res.json({ message });
  });

  router.get('/pins', async (req, res) => {
    const hasUser = req.query.with !== undefined;
    const hasGroup = req.query.group !== undefined;
    if (hasUser === hasGroup) {
      throw apiError(400, 'Provide exactly one of with or group');
    }
    const conversation = hasUser
      ? { withUser: parseInteger(req.query.with, { minimum: 1, name: 'with' }) }
      : { groupId: parseInteger(req.query.group, { minimum: 1, name: 'group' }) };
    const messages = await messageService.listPinnedMessages(req.user.id, conversation);
    res.json({ messages });
  });

  router.get('/messages', async (req, res) => {
    const afterSeq = parseInteger(req.query.after, {
      fallback: 0,
      name: 'after',
    });
    const limit = parseInteger(req.query.limit, {
      fallback: config.messagePageLimit,
      minimum: 1,
      name: 'limit',
    });
    const messages = await messageService.syncForUser(
      req.user.id,
      afterSeq,
      Math.min(limit, config.messagePageLimit),
    );
    res.json({ messages });
  });

  router.get('/messages/search', async (req, res) => {
    const hasUser = req.query.with !== undefined;
    const hasGroup = req.query.group !== undefined;
    if (hasUser === hasGroup) {
      throw apiError(400, 'Provide exactly one of with or group');
    }
    const query = req.query.q;
    if (typeof query !== 'string') {
      throw apiError(400, 'Search text is required');
    }
    const conversation = hasUser
      ? { withUser: parseInteger(req.query.with, { minimum: 1, name: 'with' }) }
      : { groupId: parseInteger(req.query.group, { minimum: 1, name: 'group' }) };
    const messages = await messageService.searchMessages(req.user.id, query, conversation);
    res.json({ messages });
  });

  router.put('/messages/read', async (req, res) => {
    const hasUser = req.body?.with !== undefined;
    const hasGroup = req.body?.group !== undefined;
    if (hasUser === hasGroup) {
      throw apiError(400, 'Provide exactly one of with or group');
    }
    const conversation = hasUser
      ? { withUser: parseInteger(req.body.with, { minimum: 1, name: 'with' }) }
      : { groupId: parseInteger(req.body.group, { minimum: 1, name: 'group' }) };
    const seq = parseInteger(req.body?.seq, { name: 'seq' });
    const result = await messageService.markConversationRead(req.user.id, conversation, seq);
    res.json(result);
  });

  router.get('/messages/read-receipts', async (req, res) => {
    const hasUser = req.query.with !== undefined;
    const hasGroup = req.query.group !== undefined;
    if (hasUser === hasGroup) {
      throw apiError(400, 'Provide exactly one of with or group');
    }
    const conversation = hasUser
      ? { withUser: parseInteger(req.query.with, { minimum: 1, name: 'with' }) }
      : { groupId: parseInteger(req.query.group, { minimum: 1, name: 'group' }) };
    const receipts = await messageService.listReadReceipts(req.user.id, conversation);
    res.json({ receipts });
  });

  router.get('/messages/deletions', async (req, res) => {
    const afterId = parseInteger(req.query.after, {
      fallback: 0,
      name: 'after',
    });
    const deletions = await messageService.syncDeletionsForUser(
      req.user.id,
      afterId,
      100,
    );
    res.json(deletions);
  });

  router.get('/history', async (req, res) => {
    const hasUser = req.query.with !== undefined;
    const hasGroup = req.query.group !== undefined;
    if (hasUser === hasGroup) {
      throw apiError(400, 'Provide exactly one of with or group');
    }

    const beforeSeq = req.query.before === undefined
      ? null
      : parseInteger(req.query.before, { name: 'before' });
    const limit = parseInteger(req.query.limit, {
      fallback: config.historyPageLimit,
      minimum: 1,
      name: 'limit',
    });
    const pageSize = Math.min(limit, config.historyPageLimit);

    if (hasUser) {
      const withUser = parseInteger(req.query.with, {
        minimum: 1,
        name: 'with',
      });
      if (!usersRepo.findById(withUser)) {
        throw apiError(404, 'User not found');
      }

      const result = messagesRepo.getHistory({
        userId: req.user.id,
        withUser,
        beforeSeq,
        limit: pageSize,
      });
      res.json(result);
      return;
    }

    const groupId = parseInteger(req.query.group, {
      minimum: 1,
      name: 'group',
    });
    if (!groupsRepo.isMember(groupId, req.user.id)) {
      throw apiError(403, 'You are not a member of this group');
    }

    const result = messagesRepo.getHistory({
      userId: req.user.id,
      groupId,
      beforeSeq,
      limit: pageSize,
    });
    res.json(result);
  });

  return router;
}