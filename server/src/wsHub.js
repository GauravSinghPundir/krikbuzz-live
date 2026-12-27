import { WebSocketServer } from 'ws';
import { pool } from './db.js';

// Map<matchId, Set<ClientState>>
const rooms = new Map();

function getRoom(matchId) {
  if (!rooms.has(matchId)) rooms.set(matchId, new Set());
  return rooms.get(matchId);
}

export function broadcastToMatch(matchId, payloadObj) {
  const room = rooms.get(matchId);
  if (!room || room.size === 0) return;

  const serialized = JSON.stringify(payloadObj);
  const seq = payloadObj.type === 'ball' ? payloadObj.seq : null;

  for (const client of room) {
    if (client.ws.readyState !== 1) continue;
    if (client.state === 'replaying') {
      client.queue.push({ seq, serialized });
    } else {
      client.ws.send(serialized);
    }
  }
}

export function attachWebSocketHub(httpServer) {
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req, url);
    });
  });

  wss.on('connection', async (ws, _req, url) => {
    const matchId = url.searchParams.get('matchId') || 'demo';
    const sinceParam = url.searchParams.get('since');
    const since = sinceParam !== null ? parseInt(sinceParam, 10) : null;

    const client = { ws, state: 'replaying', queue: [], lastSentSeq: since ?? -1 };
    const room = getRoom(matchId);
    room.add(client);

    ws.on('close', () => room.delete(client));
    ws.on('error', () => room.delete(client));

    try {
      // 1. Fetch missed balls from Postgres if `since` was provided
      if (Number.isInteger(since)) {
        const { rows } = await pool.query(
          `SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC`,
          [matchId, since]
        );
        for (const ball of rows) {
          if (ws.readyState !== 1) return;
          ws.send(JSON.stringify({ type: 'ball', ...ball }));
          client.lastSentSeq = ball.seq;
        }
      }

      // 2. Drain buffered live messages without duplicates
      for (const item of client.queue) {
        if (ws.readyState !== 1) return;
        if (item.seq !== null && item.seq <= client.lastSentSeq) continue;
        ws.send(item.serialized);
        if (item.seq !== null) client.lastSentSeq = item.seq;
      }

      // 3. Switch to live stream
      client.queue = [];
      client.state = 'live';
    } catch (err) {
      console.error('WS replay error:', err);
      ws.close(1011, 'Replay failed');
    }
  });

  return wss;
}