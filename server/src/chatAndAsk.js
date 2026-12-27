import express from 'express';
import { pool } from './db.js';
import { requireAuth } from './auth.js';
import { moderateChatMessage, answerMatchQuestion } from './ai.js';
import { broadcastToMatch } from './wsHub.js';

export const chatAndAskRouter = express.Router();

// In-memory sliding window: Map<userId, number[] (timestamps in ms)>
const rateBuckets = new Map();
const WINDOW_MS = 10_000;
const MAX_MSGS = 5;

function isRateLimited(userId) {
  const now = Date.now();
  const timestamps = (rateBuckets.get(userId) || []).filter((t) => now - t < WINDOW_MS);
  if (timestamps.length >= MAX_MSGS) {
    rateBuckets.set(userId, timestamps);
    return true;
  }
  timestamps.push(now);
  rateBuckets.set(userId, timestamps);
  return false;
}

chatAndAskRouter.get('/:id/chat', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT id, match_id, user_id, user_name, text, created_at
     FROM chat_messages
     WHERE match_id = $1
     ORDER BY id DESC
     LIMIT 50`,
    [req.params.id]
  );
  res.json({ messages: rows.reverse() });
});

chatAndAskRouter.post('/:id/chat', requireAuth, async (req, res) => {
  const text = (req.body?.text || '').trim();
  if (!text || text.length > 300) {
    return res.status(400).json({ error: 'Message text is required (max 300 chars)' });
  }

  // 1. Rate limit FIRST (5 msgs / 10s) so spammers never burn LLM quota
  if (isRateLimited(req.user.id)) {
    return res.status(429).json({ error: 'Rate limit exceeded: max 5 messages per 10 seconds' });
  }

  // 2. AI Moderation (HTTP 422 on abuse)
  const mod = await moderateChatMessage(text);
  if (!mod.allowed) {
    return res.status(422).json({ error: mod.reason || 'Message blocked by moderation' });
  }

  // 3. Persist & broadcast
  const { rows } = await pool.query(
    `INSERT INTO chat_messages (match_id, user_id, user_name, text)
     VALUES ($1, $2, $3, $4)
     RETURNING id, match_id, user_id, user_name, text, created_at`,
    [req.params.id, req.user.id, req.user.name, text]
  );

  const message = rows[0];
  broadcastToMatch(req.params.id, { type: 'chat', message });
  return res.status(201).json({ message });
});

chatAndAskRouter.post('/:id/ask', async (req, res) => {
  const question = (req.body?.question || '').trim();
  if (!question) return res.status(400).json({ error: 'question is required' });

  try {
    const answer = await answerMatchQuestion(req.params.id, question);
    return res.json({ answer });
  } catch (err) {
    console.error('Ask error:', err);
    return res.status(500).json({ error: 'Failed to answer question' });
  }
});