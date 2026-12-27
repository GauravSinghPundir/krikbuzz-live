import { pool } from './db.js';
import { broadcastToMatch } from './wsHub.js';

const BATTERS = ['V. Kohli', 'R. Sharma', 'S. Gill', 'S. Yadav', 'H. Pandya', 'R. Jadeja'];
const BOWLERS = ['M. Starc', 'P. Cummins', 'J. Hazlewood', 'A. Zampa', 'G. Maxwell'];
const BUCKETS = ['0-5', '6-10', '11+'];

function getBucket(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

function pickRandomOutcome() {
  const r = Math.random();
  if (r < 0.06) return { runs: 0, extra_runs: 1, extra_type: 'wide', is_legal: false, is_wicket: false };
  if (r < 0.09) return { runs: 1, extra_runs: 1, extra_type: 'noball', is_legal: false, is_wicket: false };
  if (r < 0.16) return { runs: 0, extra_runs: 0, extra_type: null, is_legal: true, is_wicket: true, wicket_type: 'caught' };
  if (r < 0.44) return { runs: 0, extra_runs: 0, extra_type: null, is_legal: true, is_wicket: false };
  if (r < 0.76) return { runs: 1, extra_runs: 0, extra_type: null, is_legal: true, is_wicket: false };
  if (r < 0.86) return { runs: 2, extra_runs: 0, extra_type: null, is_legal: true, is_wicket: false };
  if (r < 0.95) return { runs: 4, extra_runs: 0, extra_type: null, is_legal: true, is_wicket: false };
  return { runs: 6, extra_runs: 0, extra_type: null, is_legal: true, is_wicket: false };
}

async function scoreOverPredictions(matchId, innings, overNum) {
  const { rows } = await pool.query(
    `SELECT COALESCE(SUM(runs + extra_runs), 0)::int AS over_runs
     FROM balls WHERE match_id = $1 AND innings = $2 AND over_num = $3`,
    [matchId, innings, overNum]
  );
  const actualBucket = getBucket(rows[0].over_runs);
  const actualIdx = BUCKETS.indexOf(actualBucket);

  const preds = await pool.query(
    `SELECT id, bucket FROM predictions
     WHERE match_id = $1 AND innings = $2 AND over_num = $3 AND points_awarded IS NULL`,
    [matchId, innings, overNum]
  );

  for (const p of preds.rows) {
    const diff = Math.abs(BUCKETS.indexOf(p.bucket) - actualIdx);
    const pts = diff === 0 ? 10 : diff === 1 ? 3 : 0;
    await pool.query(`UPDATE predictions SET points_awarded = $1 WHERE id = $2`, [pts, p.id]);
  }

  broadcastToMatch(matchId, { type: 'over_scored', innings, over: overNum, actualBucket });
}

export async function simulateNextBall(matchId, onBallCreated) {
  const { rows: lastRows } = await pool.query(
    `SELECT * FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT 1`,
    [matchId]
  );
  const last = lastRows[0];
  const nextSeq = last ? last.seq + 1 : 1;

  // Determine current innings & legal ball count in this innings
  let innings = last ? last.innings : 1;
  const { rows: statsRows } = await pool.query(
    `SELECT
       COUNT(*) FILTER (WHERE is_legal)::int AS legal_balls,
       COUNT(*) FILTER (WHERE is_wicket)::int AS wickets
     FROM balls WHERE match_id = $1 AND innings = $2`,
    [matchId, innings]
  );
  let legalBalls = statsRows[0].legal_balls;
  let wickets = statsRows[0].wickets;

  // Loop match cleanly after 5 overs (30 legal balls) or 10 wickets per innings
  if (legalBalls >= 30 || wickets >= 10) {
    innings = innings + 1;
    legalBalls = 0;
    wickets = 0;
  }

  const outcome = pickRandomOutcome();
  const overNum = Math.floor(legalBalls / 6) + 1; // 1-indexed over number
  const ballInOver = (legalBalls % 6) + (outcome.is_legal ? 1 : 0);

  const striker = BATTERS[wickets % BATTERS.length];
  const bowler = BOWLERS[(overNum - 1) % BOWLERS.length];

  const { rows: inserted } = await pool.query(
    `INSERT INTO balls
      (match_id, seq, innings, over_num, ball_in_over, is_legal, runs, extra_runs, extra_type, is_wicket, wicket_type, striker, bowler)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     RETURNING *`,
    [
      matchId, nextSeq, innings, overNum, ballInOver,
      outcome.is_legal, outcome.runs, outcome.extra_runs,
      outcome.extra_type, outcome.is_wicket, outcome.wicket_type || null,
      striker, bowler,
    ]
  );

  const ball = inserted[0];

  await pool.query(
    `UPDATE matches SET current_innings = $1, current_over = $2 WHERE id = $3`,
    [innings, overNum, matchId]
  );

  // Broadcast immediately (<50ms) — never block on AI commentary
  broadcastToMatch(matchId, { type: 'ball', ...ball });

  // Score predictions if this legal ball completed the over
  if (outcome.is_legal && (legalBalls + 1) % 6 === 0) {
    scoreOverPredictions(matchId, innings, overNum).catch(console.error);
  }

  // Fire async hook (Phase 3 AI commentary)
  if (onBallCreated) onBallCreated(ball);

  return ball;
}

export function startDemoSimulator(onBallCreated) {
  setInterval(() => {
    simulateNextBall('demo', onBallCreated).catch((err) =>
      console.error('Demo simulator error:', err.message)
    );
  }, 3000);
}