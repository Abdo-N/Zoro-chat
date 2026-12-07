import express from 'express';
import { createServer } from 'node:http';
import { config } from './config.js';
import { requireAuth } from './auth/index.js';
import * as groupsRepo from './db/groupsRepo.js';
import * as metrics from './metrics/metrics.js';
import * as usersRepo from './db/usersRepo.js';
import { createGroupsRouter } from './routes/groups.js';
import { createMetricsRouter } from './routes/metrics.js';
import { attachSocketIo } from './sockets/index.js';

const app = express();

app.use(express.json());

app.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

app.get('/', (_req, res) => {
  res.send('Hello from the server!');
});

app.use('/api', createMetricsRouter({ metrics }));

app.use('/api', createGroupsRouter({
  requireAuth,
  groupsRepo,
  usersRepo,
}));



const httpServer = createServer(app);

attachSocketIo(httpServer);

httpServer.listen(config.port, config.host, () => {
  console.log(`Server listening on http://${config.host}:${config.port}`);
});