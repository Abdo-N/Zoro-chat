import express from 'express';
import { createServer } from 'node:http';
import { attachSocketIo } from './sockets/index.js';
import { createAuthRouter } from './routes/auth.js';
import { createGroupsRouter } from './routes/groups.js';
import { createMessagesRouter } from './routes/messages.js';
import { createMetricsRouter } from './routes/metrics.js';
import { requireAuth, verifySocketToken } from './auth/index.js';
import { sendMessage, syncForUser } from './services/messageService.js';
import { metrics } from './metrics/metrics.js';
import { usersRepo } from './db/usersRepo.js';
import { groupsRepo } from './db/groupsRepo.js';
import { messagesRepo } from './db/messagesRepo.js';

const app = express();
const port = process.env.PORT || 3000;

app.use(express.json());

app.use("/", (req, res) => {
    res.send("Hello from the server!");
});

// Mount REST API routes under /api.
app.use('/api', createAuthRouter({ usersRepo }));
app.use('/api', createGroupsRouter({
  requireAuth,
  groupsRepo,
  usersRepo,
}));
app.use('/api', createMessagesRouter({
  requireAuth,
  messageService: { sendMessage, syncForUser },
  messagesRepo,
  usersRepo,
  groupsRepo,
  metrics,
}));
app.use('/api', createMetricsRouter({ metrics }));

// Create a raw HTTP server so Socket.IO can attach to it alongside Express.
const httpServer = createServer(app);
attachSocketIo(httpServer, { requireAuth: verifySocketToken, metrics });

httpServer.listen(port, () => {
	console.log(`Server listening on port ${port}`);
});
