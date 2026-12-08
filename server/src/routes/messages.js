import { Router } from 'express';
import { config } from '../config.js';

function parseInteger(value, { fallback, minimum = 0, name }) {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'string' || value.trim() === '') {
    throw Object.assign(new Error(`${name} must be an integer`), { status: 400 });
  }

  const parsed = Number(value);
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

export function createMessagesRouter({ requireAuth, messageService, messagesRepo, usersRepo, groupsRepo, metrics }) {
  if (typeof requireAuth !== 'function') {
    throw new TypeError('requireAuth middleware is required');
  }
  if (typeof messageService?.sendMessage !== 'function' ||
      typeof messageService?.syncForUser !== 'function') {
    throw new TypeError('messageService.sendMessage and syncForUser are required');
  }
  if (typeof messagesRepo?.getHistory !== 'function' ||
      typeof usersRepo?.findById !== 'function' ||
      typeof groupsRepo?.isMember !== 'function' ||
      typeof metrics?.restRequest !== 'function') {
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
    };
    const result = await messageService.sendMessage(req.user.id, payload);
    res.status(result.created ? 201 : 200).json({ message: result.message });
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