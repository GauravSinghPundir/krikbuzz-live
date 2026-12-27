import express from 'express';
import { pool } from './db.js';
import { requireAuth, requireAdmin } from './auth.js';
import { simulateNextBall } from './simulator.js';

export function createMatchRouter(onBallCreated) {
  const router = express.Router();

  router.get('/', async (_req, res) => {
    const { rows } = await pool.query(`SELECT * FROM matches ORDER BY created_at DESC`);
    res.json({ matches: rows });
  });

  router.get('/:id/balls', async (req, res) => {
    const since = parseInt(req.query.since ?? '0', 10) || 0;
    const { rows } = await pool.query(
      `SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC`,
      [req.params.id, since]
    );
    res.json({ balls: rows });
  });

  router.post('/:id/predictions', requireAuth, async (req, res) => {
    const { innings, over, bucket } = req.body || {};
    if (!Number.isInteger(innings) || !Number.isInteger(over) || !['0-5', '6-10', '11+'].includes(bucket)) {
      return res.status(400).json({ error: 'Valid innings, over, and bucket (0-5, 6-10, 11+) required' });
    }

    // Lock check: reject if any ball has already been bowled in that innings/over
    const { rows: started } = await pool.query(
      `SELECT 1 FROM balls WHERE match_id = $1 AND innings = $2 AND over_num >= $3 LIMIT 1`,
      [req.params.id, innings, over]
    );
    if (started.length > 0) {
      return res.status(400).json({ error: 'Predictions are locked for this over' });
    }

    try {
      const { rows } = await pool.query(
        `INSERT INTO predictions (match_id, user_id, innings, over_num, bucket)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [req.params.id, req.user.id, innings, over, bucket]
      );
      return res.status(201).json({ prediction: rows[0] });
    } catch (err) {
      if (err.code === '23505') {
        return res.status(409).json({ error: 'You already predicted this over' });
      }
      return res.status(500).json({ error: 'Failed to save prediction' });
    }
  });

  router.get('/:id/leaderboard', async (req, res) => {
    const { rows } = await pool.query(
      `SELECT u.id AS user_id, u.name,
              COALESCE(SUM(p.points_awarded), 0)::int AS points,
              COUNT(p.id)::int AS total_predictions
       FROM predictions p
       JOIN users u ON u.id = p.user_id
       WHERE p.match_id = $1
       GROUP BY u.id, u.name
       ORDER BY points DESC, total_predictions ASC
       LIMIT 50`,
      [req.params.id]
    );
    res.json({ leaderboard: rows });
  });

  router.post('/:id/simulate', requireAuth, requireAdmin, async (req, res) => {
    try {
      const ball = await simulateNextBall(req.params.id, onBallCreated);
      res.status(201).json({ ball });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  return router;
}