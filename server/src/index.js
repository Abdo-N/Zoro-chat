import express from 'express';
import { createServer } from 'node:http';
import { config } from './config.js';
import { requireAuth } from './auth/index.js';
import * as groupsRepo from './db/groupsRepo.js';
import * as metrics from './metrics/metrics.js';
import * as usersRepo from './db/usersRepo.js';
import { createGroupsRouter } from './routes/groups.js';
import { createMetricsRouter } from './routes/metrics.js';
import {
  attachSocketIo,
  createGroupEvents,
} from './sockets/index.js';
import { createAuthRouter } from './routes/auth.js';
import * as usersRepo from './db/usersRepo.js';
import { createAuthRouter } from './routes/auth.js';

const app = express();
const port = process.env.PORT || 3000;

app.use(express.json());
app.use('/api', createAuthRouter({ usersRepo }));

app.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

app.get('/', (_req, res) => {
  res.send('Hello from the server!');
});

const httpServer = createServer(app);
const io = attachSocketIo(httpServer);
const groupEvents = createGroupEvents(io);

app.use('/api', createMetricsRouter({ metrics }));

app.use('/api', createAuthRouter({ usersRepo, requireAuth }));
app.use('/', (_req, res) => {
  res.send('Hello from the server!');
});

app.use('/api', createGroupsRouter({
  requireAuth,
  groupsRepo,
  usersRepo,
  groupEvents,
}));

httpServer.listen(config.port, config.host, () => {
  console.log(`Server listening on http://${config.host}:${config.port}`);
app.listen(port, () => {
  console.log(`Server listening on port ${port}`);
});