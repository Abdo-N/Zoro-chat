import { Router } from 'express';

function badRequest(message) {
  return {
    status: 400,
    body: { error: message },
  };
}

export function createGroupsRouter({ requireAuth, groupsRepo, usersRepo , groupEvents }) {
  if (typeof requireAuth !== 'function') {
    throw new TypeError('requireAuth middleware is required');
  }

  if (
    typeof groupsRepo?.createGroup !== 'function'
    || typeof groupsRepo?.listForUser !== 'function'
    || typeof groupsRepo?.findById !== 'function'
    || typeof groupsRepo?.isMember !== 'function'
    || typeof groupsRepo?.addMember !== 'function'
  ) {
    throw new TypeError('groupsRepo dependencies are incomplete');
  }

  if (typeof usersRepo?.findById !== 'function') {
    throw new TypeError('usersRepo.findById is required');
  }

  const router = Router();
  router.use(requireAuth);

  router.post('/groups', async (req, res) => {
    const name = typeof req.body?.name === 'string'
      ? req.body.name.trim()
      : '';

    const memberIdsInput = req.body?.member_ids;

    if (!name) {
      const error = badRequest('Group name is required');
      return res.status(error.status).json(error.body);
    }

    if (!Array.isArray(memberIdsInput)) {
      const error = badRequest('member_ids must be an array');
      return res.status(error.status).json(error.body);
    }

    const memberIds = [
      ...new Set(
        memberIdsInput
          .map(value => Number(value))
          .filter(value => Number.isInteger(value) && value > 0),
      ),
    ];

    if (memberIds.length < 1) {
      const error = badRequest(
        'A group must contain at least one other member',
      );
      return res.status(error.status).json(error.body);
    }

    for (const memberId of memberIds) {
      if (!usersRepo.findById(memberId)) {
        return res.status(404).json({
          error: 'User not found',
        });
      }
    }

    const group = groupsRepo.createGroup(
      name,
      req.user.id,
      memberIds,
    );

    await groupEvents.notifyGroupCreated(group);


    return res.status(201).json({ group });
  });

  router.get('/groups', (req, res) => {
    const groups = groupsRepo.listForUser(req.user.id);
    return res.json({ groups });
  });

  router.post('/groups/:id/members', async  (req, res) => {
    const groupId = Number(req.params.id);
    const userId = Number(req.body?.user_id);

    if (
      !Number.isInteger(groupId)
      || groupId < 1
      || !Number.isInteger(userId)
      || userId < 1
    ) {
      const error = badRequest('Invalid group or user ID');
      return res.status(error.status).json(error.body);
    }

    const group = groupsRepo.findById(groupId);



    if (!group) {
      return res.status(404).json({
        error: 'Group not found',
      });
    }

    if (!groupsRepo.isMember(groupId, req.user.id)) {
      return res.status(403).json({
        error: 'You are not a member of this group',
      });
    }

    if (!usersRepo.findById(userId)) {
      return res.status(404).json({
        error: 'User not found',
      });
    }

    if (typeof groupEvents?.notifyGroupCreated !== 'function') {
     throw new TypeError('groupEvents.notifyGroupCreated is required');
    }

    const wasMember = groupsRepo.isMember(groupId, userId);
    const updatedGroup = groupsRepo.addMember(groupId, userId);

    if (!wasMember) {
      await groupEvents.notifyGroupCreated(updatedGroup);
    }

    return res.status(200).json({
      group: updatedGroup,
    });
  });

  return router;
}