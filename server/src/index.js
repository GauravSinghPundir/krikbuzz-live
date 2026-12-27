import 'dotenv/config';
import express from 'express';
import http from 'http';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import { initDb } from './db.js';
import { authRouter } from './auth.js';
import { createMatchRouter } from './matches.js';
import { chatAndAskRouter } from './chatAndAsk.js';
import { attachWebSocketHub } from './wsHub.js';
import { startDemoSimulator } from './simulator.js';
import { generateBallCommentary } from './ai.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();

app.use(cors());
app.use(express.json());

const onBallCreated = (ball) => {
  generateBallCommentary(ball).catch((err) =>
    console.error('Async commentary failed:', err.message)
  );
};

app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
app.use('/api/auth', authRouter);
app.use('/api/matches', createMatchRouter(onBallCreated));
app.use('/api/matches', chatAndAskRouter);

// Serve built React frontend after API routes
const clientDist = path.resolve(__dirname, '../../client/dist');
app.use(express.static(clientDist));
app.use((req, res, next) => {
  if (req.path.startsWith('/api') || req.path.startsWith('/ws')) return next();
  res.sendFile(path.join(clientDist, 'index.html'));
});

const server = http.createServer(app);
attachWebSocketHub(server);

const PORT = process.env.PORT || 4000;
initDb()
  .then(() => {
    server.listen(PORT, () => {
      console.log(`Krikbuzz Live server running on :${PORT}`);
      startDemoSimulator(onBallCreated);
    });
  })
  .catch((err) => {
    console.error('Failed to boot:', err);
    process.exit(1);
  });