import { Router } from 'express';
import {
  hashPassword as defaultHashPassword,
  requireAuth as defaultRequireAuth,
  signToken as defaultSignToken,
  verifyPassword as defaultVerifyPassword,
} from '../auth/index.js';

const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,20}$/;
const INVALID_CREDENTIALS = 'Invalid username or password';

function publicUser(user) {
  if (!user || !Number.isSafeInteger(user.id) || typeof user.username !== 'string') {
    throw new TypeError('usersRepo returned an invalid user');
  }

  return { id: user.id, username: user.username };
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

  router.get('/users', requireAuth, (req, res) => {
    const users = usersRepo.listAll(req.user.id).map(publicUser);
    return res.json({ users });
  });

  return router;
}