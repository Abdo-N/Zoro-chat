import express from 'express';
import { createServer } from 'node:http';
import { attachSocketIo } from './sockets/index.js';

const app = express();
const port = process.env.PORT || 3000;

app.use(express.json());

app.use("/", (req, res) => {
    res.send("Hello from the server!");
});

// Create a raw HTTP server so Socket.IO can attach to it alongside Express.
const httpServer = createServer(app);
attachSocketIo(httpServer);

httpServer.listen(port, () => {
	console.log(`Server listening on port ${port}`);
});
