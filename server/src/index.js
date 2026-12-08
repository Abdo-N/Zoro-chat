import express from 'express';
import { createServer } from 'node:http';
import { config } from './config.js';
import { requireAuth } from './auth/index.js';
import * as groupsRepo from './db/groupsRepo.js';
import * as metrics from './metrics/metrics.js';
import * as usersRepo from './db/usersRepo.js';
import { createGroupsRouter } from './routes/groups.js';
import { createMetricsRouter } from './routes/metrics.js';
import { createGifsRouter } from './routes/gifs.js';
import { createPreferencesRouter } from './routes/preferences.js';
import { createMessagesRouter } from './routes/messages.js';
import * as messagesRepo from './db/messagesRepo.js';
import * as preferencesRepo from './db/preferencesRepo.js';
import * as messageService from './services/messageService.js';
import {
  attachSocketIo,
  createGroupEvents,
  createMessageEvents,
} from './sockets/index.js';
import { createAuthRouter } from './routes/auth.js';

const app = express();

app.use(express.json({ limit: '8mb' }));

app.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

app.get('/', (_req, res) => {
  res.send('Hello from the server!');
});

const httpServer = createServer(app);
const io = attachSocketIo(httpServer);
const groupEvents = createGroupEvents(io);
const messageEvents = createMessageEvents(io);

app.use('/api', createMetricsRouter({ metrics }));
app.use('/api', createAuthRouter({ usersRepo, requireAuth }));
app.use('/api', createGifsRouter({ requireAuth }));
app.use('/api', createPreferencesRouter({ requireAuth, preferencesRepo }));
app.use('/api', createMessagesRouter({
  requireAuth,
  messageService,
  messagesRepo,
  usersRepo,
  groupsRepo,
  metrics,
  messageEvents,
}));
app.use('/api', createGroupsRouter({
  requireAuth,
  groupsRepo,
  usersRepo,
  groupEvents,
}));

app.use((error, _req, res, _next) => {
  const status = Number.isInteger(error?.status) ? error.status : 500;
  if (status >= 500) console.error('Request failed:', error);
  res.status(status).json({
    error: status >= 500 ? 'Internal server error' : error.message,
  });
});

httpServer.listen(config.port, config.host, () => {
  console.log(`Server listening on http://${config.host}:${config.port}`);
});