import { Router } from 'express';
import {
  hashPassword as defaultHashPassword,
  requireAuth as defaultRequireAuth,
  signToken as defaultSignToken,
  verifyPassword as defaultVerifyPassword,
} from '../auth/index.js';

const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,20}$/;
const INVALID_CREDENTIALS = 'Invalid username or password';
const MAX_AVATAR_BYTES = 500_000;
const AVATAR_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

function publicUser(user) {
  if (!user || !Number.isSafeInteger(user.id) || typeof user.username !== 'string') {
    throw new TypeError('usersRepo returned an invalid user');
  }

  return {
    id: user.id,
    username: user.username,
    ...(typeof user.avatar_url === 'string' ? { avatar_url: user.avatar_url } : {}),
  };
}

function validateAvatar({ mimeType, data }) {
  if (typeof mimeType !== 'string' || !AVATAR_MIME_TYPES.has(mimeType)) {
    throw Object.assign(new Error('Choose a PNG, JPEG, or WebP profile picture'), { status: 400 });
  }
  if (
    typeof data !== 'string'
    || data.length === 0
    || data.length % 4 !== 0
    || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)
  ) {
    throw Object.assign(new Error('Profile picture data is invalid'), { status: 400 });
  }

  const bytes = Buffer.from(data, 'base64');
  if (bytes.length === 0 || bytes.length > MAX_AVATAR_BYTES || bytes.toString('base64') !== data) {
    throw Object.assign(new Error('Profile pictures must be 500 KB or smaller'), { status: 400 });
  }
  const validSignature = mimeType === 'image/png'
    ? bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    : mimeType === 'image/jpeg'
      ? bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
      : bytes.length >= 12
        && bytes.subarray(0, 4).toString('ascii') === 'RIFF'
        && bytes.subarray(8, 12).toString('ascii') === 'WEBP';
  if (!validSignature) {
    throw Object.assign(new Error('Profile picture content does not match its image type'), { status: 400 });
  }
  return bytes;
}

function isDuplicateUsernameError(error) {
  return error?.code === 'SQLITE_CONSTRAINT_UNIQUE'
    && error.message.includes('users.username');
}

export function createAuthRouter({
  usersRepo,
  hashPassword = defaultHashPassword,
  verifyPassword = defaultVerifyPassword,
  signToken = defaultSignToken,
  requireAuth = defaultRequireAuth,
}) {
  if (
    typeof usersRepo?.createUser !== 'function'
    || typeof usersRepo?.findByUsername !== 'function'
    || typeof usersRepo?.listAll !== 'function'
    || typeof usersRepo?.getAvatarById !== 'function'
    || typeof usersRepo?.saveAvatarForUser !== 'function'
    || typeof usersRepo?.deleteAvatarForUser !== 'function'
  ) {
    throw new TypeError('usersRepo dependencies are incomplete');
  }
  if (
    typeof hashPassword !== 'function'
    || typeof verifyPassword !== 'function'
    || typeof signToken !== 'function'
    || typeof requireAuth !== 'function'
  ) {
    throw new TypeError('Auth dependencies are incomplete');
  }

  const router = Router();

  router.post('/auth/register', async (req, res) => {
    const { username, password } = req.body ?? {};
    if (typeof username !== 'string' || !USERNAME_PATTERN.test(username)) {
      return res.status(400).json({
        error: 'Username must be 3-20 letters, digits, or underscores',
      });
    }
    if (typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({
        error: 'Password must be at least 6 characters',
      });
    }

    if (usersRepo.findByUsername(username)) {
      return res.status(409).json({ error: 'Username already exists' });
    }

    const passwordHash = await hashPassword(password);
    let user;
    try {
      user = usersRepo.createUser(username, passwordHash);
    } catch (error) {
      if (isDuplicateUsernameError(error)) {
        return res.status(409).json({ error: 'Username already exists' });
      }
      throw error;
    }

    const safeUser = publicUser(user);
    return res.status(201).json({
      token: signToken(safeUser),
      user: safeUser,
    });
  });

  router.post('/auth/login', async (req, res) => {
    const { username, password } = req.body ?? {};
    if (typeof username !== 'string' || typeof password !== 'string') {
      return res.status(401).json({ error: INVALID_CREDENTIALS });
    }

    const user = usersRepo.findByUsername(username);
    const passwordMatches = user
      ? await verifyPassword(password, user.password_hash)
      : false;
    if (!passwordMatches) {
      return res.status(401).json({ error: INVALID_CREDENTIALS });
    }

    const safeUser = publicUser(user);
    return res.json({
      token: signToken(safeUser),
      user: safeUser,
    });
  });

  router.put('/users/me/avatar', requireAuth, (req, res) => {
    const body = req.body ?? {};
    const data = validateAvatar(body);
    const avatar_url = usersRepo.saveAvatarForUser(req.user.id, body.mimeType, data);
    return res.json({
      user: publicUser({ id: req.user.id, username: req.user.username, avatar_url }),
    });
  });

  router.delete('/users/me/avatar', requireAuth, (req, res) => {
    usersRepo.deleteAvatarForUser(req.user.id);
    return res.json({ user: publicUser(req.user) });
  });

  router.get('/users/:id/avatar', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) {
      return res.status(400).json({ error: 'id must be a positive integer' });
    }
    const avatar = usersRepo.getAvatarById(id);
    if (!avatar) return res.status(404).json({ error: 'Profile picture not found' });
    res.set('Content-Type', avatar.mime_type);
    res.set('Cache-Control', 'public, max-age=31536000, immutable');
    return res.send(avatar.data);
  });

  router.get('/users', requireAuth, (req, res) => {
    const users = usersRepo.listAll(req.user.id).map(publicUser);
    return res.json({ users });
  });

  return router;
}