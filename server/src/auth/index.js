import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';

const PASSWORD_ROUNDS = 10;
const TOKEN_LIFETIME = '7d';

function getJwtSecret() {
  if (!config.jwtSecret) {
    throw new Error('JWT_SECRET must be configured');
  }

  return config.jwtSecret;
}

function getIdentity(user) {
  if (!Number.isSafeInteger(user?.id) || user.id < 1
      || typeof user.username !== 'string' || user.username.length === 0) {
    throw new TypeError('A valid user id and username are required');
  }

  return { id: user.id, username: user.username };
}

export function hashPassword(password) {
  if (typeof password !== 'string') {
    throw new TypeError('Password must be a string');
  }

  return bcrypt.hash(password, PASSWORD_ROUNDS);
}

export function verifyPassword(password, passwordHash) {
  if (typeof password !== 'string' || typeof passwordHash !== 'string') {
    throw new TypeError('Password and password hash must be strings');
  }

  return bcrypt.compare(password, passwordHash);
}

export function signToken(user) {
  const identity = getIdentity(user);
  return jwt.sign(identity, getJwtSecret(), { expiresIn: TOKEN_LIFETIME });
}

export function verifyToken(token) {
  if (typeof token !== 'string' || token.length === 0) {
    throw new jwt.JsonWebTokenError('Token is required');
  }

  const payload = jwt.verify(token, getJwtSecret());
  if (typeof payload !== 'object' || payload === null
      || !Number.isSafeInteger(payload.id) || payload.id < 1
      || typeof payload.username !== 'string' || payload.username.length === 0) {
    throw new jwt.JsonWebTokenError('Token payload is invalid');
  }

  return { id: payload.id, username: payload.username };
}

export function requireAuth(req, res, next) {
  const authorization = req.get('authorization');
  const match = typeof authorization === 'string'
    ? authorization.match(/^Bearer\s+(\S+)$/i)
    : null;

  if (!match) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  try {
    req.user = verifyToken(match[1]);
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }

    return next(error);
  }

  return next();
}

export function verifySocketToken(token) {
  return verifyToken(token);
}