import { fileURLToPath } from 'node:url';
import path from 'node:path';

try {
  process.loadEnvFile(fileURLToPath(new URL('../../.env', import.meta.url)));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

function positiveInteger(value, fallback, name) {
  if (value === undefined || value === '') return fallback;

  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer`);
  }

  return parsed;
}

const projectRoot = fileURLToPath(new URL('../../', import.meta.url));

export const config = {
  host: process.env.HOST || '0.0.0.0',
  port: positiveInteger(process.env.PORT, 3000, 'PORT'),
  jwtSecret: process.env.JWT_SECRET,
  databasePath: process.env.DB_PATH
    ? process.env.DB_PATH === ':memory:'
      ? ':memory:'
      : path.resolve(projectRoot, process.env.DB_PATH)
    : fileURLToPath(new URL('../data/messaging.db', import.meta.url)),
  messagePageLimit: positiveInteger(process.env.MESSAGE_PAGE_LIMIT, 100, 'MESSAGE_PAGE_LIMIT'),
  historyPageLimit: positiveInteger(process.env.HISTORY_PAGE_LIMIT, 50, 'HISTORY_PAGE_LIMIT'),
};