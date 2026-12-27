import { GoogleGenAI } from '@google/genai';
import { pool } from './db.js';
import { broadcastToMatch } from './wsHub.js';

const ai = process.env.GEMINI_API_KEY ? new GoogleGenAI({}) : null;
const MODEL = 'gemini-3.5-flash-lite';

function fallbackCommentary(ball) {
  if (ball.is_wicket) return `OUT! ${ball.bowler} dismisses ${ball.striker} (${ball.wicket_type || 'wicket'})!`;
  if (ball.extra_type) return `${ball.extra_type.toUpperCase()} from ${ball.bowler}, ${ball.runs + ball.extra_runs} added.`;
  if (ball.runs === 6) return `MASSIVE SIX! ${ball.striker} launches ${ball.bowler} into the stands!`;
  if (ball.runs === 4) return `FOUR! Crisp shot by ${ball.striker} off ${ball.bowler}.`;
  if (ball.runs === 0) return `Dot ball. ${ball.bowler} keeps it tight to ${ball.striker}.`;
  return `${ball.striker} picks up ${ball.runs} run${ball.runs > 1 ? 's' : ''} off ${ball.bowler}.`;
}

// M6a: Non-blocking one-line commentary generated ONLY from ball data
export async function generateBallCommentary(ball) {
  let text = fallbackCommentary(ball);
  const shouldUseLlm = ai && (ball.is_wicket || ball.runs === 6 || ball.ball_in_over === 6);
  if (shouldUseLlm) {
    try {
      const prompt = `Write ONE punchy cricket commentary line (max 18 words) using ONLY these facts. Do not invent fielders, shot locations not implied, or match scores.
Facts: ${JSON.stringify({
        over: `${ball.over_num - 1}.${ball.ball_in_over}`,
        bowler: ball.bowler,
        striker: ball.striker,
        runs: ball.runs,
        extra_runs: ball.extra_runs,
        extra_type: ball.extra_type,
        is_wicket: ball.is_wicket,
        wicket_type: ball.wicket_type,
      })}`;

      const res = await ai.models.generateContent({
        model: MODEL,
        contents: prompt,
        config: { maxOutputTokens: 60 },
      });
      if (res.text?.trim()) text = res.text.trim();
    } catch (err) {
      console.error('Commentary LLM error (using fallback):', err.message);
    }
  }

  await pool.query(`UPDATE balls SET commentary = $1 WHERE id = $2`, [text, ball.id]);
  broadcastToMatch(ball.match_id, { type: 'commentary', seq: ball.seq, commentary: text });
}

// M5: Fast keyword pre-filter + LLM abuse classifier
const BLOCKED_PATTERNS = /\b(fuck|shit|bitch|asshole|bastard|slur|kill yourself|die|idiot|moron)\b/i;

export async function moderateChatMessage(text) {
  if (BLOCKED_PATTERNS.test(text)) {
    return { allowed: false, reason: 'Contains abusive or profane language.' };
  }
  if (!ai) return { allowed: true };

  try {
    const res = await ai.models.generateContent({
      model: MODEL,
      contents: `Classify this cricket fan chat message. Reply ONLY "ALLOW" or "BLOCK". Block hate speech, harassment, slurs, threats, or severe profanity. Allow normal sports banter.\nMessage: "${text}"`,
      config: { maxOutputTokens: 10 },
    });
    const verdict = (res.text || '').trim().toUpperCase();
    if (verdict.startsWith('BLOCK')) {
      return { allowed: false, reason: 'Message flagged by AI moderation.' };
    }
    return { allowed: true };
  } catch (err) {
    console.error('Moderation LLM error:', err.message);
    return { allowed: true };
  }
}

// M6b: Deterministic match stats snapshot (SQL/JS computes ALL numbers)
async function buildMatchStats(matchId) {
  const { rows: matchRows } = await pool.query(`SELECT * FROM matches WHERE id = $1`, [matchId]);
  const match = matchRows[0];
  if (!match) return null;

  const { rows: balls } = await pool.query(
    `SELECT * FROM balls WHERE match_id = $1 ORDER BY seq ASC`,
    [matchId]
  );

  const inningsMap = {};
  const batters = {};
  const bowlers = {};

  for (const b of balls) {
    if (!inningsMap[b.innings]) {
      inningsMap[b.innings] = { runs: 0, wickets: 0, legalBalls: 0, extras: 0 };
    }
    const inn = inningsMap[b.innings];
    inn.runs += b.runs + b.extra_runs;
    inn.extras += b.extra_runs;
    if (b.is_legal) inn.legalBalls += 1;
    if (b.is_wicket) inn.wickets += 1;

    if (!batters[b.striker]) batters[b.striker] = { name: b.striker, runs: 0, ballsFaced: 0, fours: 0, sixes: 0, dismissals: 0 };
    batters[b.striker].runs += b.runs;
    if (b.extra_type !== 'wide') batters[b.striker].ballsFaced += 1;
    if (b.runs === 4) batters[b.striker].fours += 1;
    if (b.runs === 6) batters[b.striker].sixes += 1;
    if (b.is_wicket) batters[b.striker].dismissals += 1;

    if (!bowlers[b.bowler]) bowlers[b.bowler] = { name: b.bowler, runsConceded: 0, legalBalls: 0, wickets: 0 };
    bowlers[b.bowler].runsConceded += b.runs + b.extra_runs;
    if (b.is_legal) bowlers[b.bowler].legalBalls += 1;
    if (b.is_wicket) bowlers[b.bowler].wickets += 1;
  }

  const currentInn = inningsMap[match.current_innings] || { runs: 0, wickets: 0, legalBalls: 0, extras: 0 };
  const oversStr = `${Math.floor(currentInn.legalBalls / 6)}.${currentInn.legalBalls % 6}`;
  const runRate = currentInn.legalBalls > 0 ? Number(((currentInn.runs / currentInn.legalBalls) * 6).toFixed(2)) : 0;
  const currentInnBalls = balls.filter((b) => b.innings === match.current_innings);
  const recentWickets = currentInnBalls
    .filter((b) => b.is_wicket)
    .map((b) => ({
      over: `${b.over_num - 1}.${b.ball_in_over}`,
      batter: b.striker,
      bowler: b.bowler,
      wicketType: b.wicket_type || 'out',
    }));

  const recentBalls = currentInnBalls.slice(-8).map((b) => ({
    over: `${b.over_num - 1}.${b.ball_in_over}`,
    bowler: b.bowler,
    striker: b.striker,
    runs: b.runs + b.extra_runs,
    isWicket: b.is_wicket,
    wicketType: b.wicket_type,
  }));
  return {
    match: { id: match.id, title: match.title, team_a: match.team_a, team_b: match.team_b, current_innings: match.current_innings },
    totalBallsRecorded: balls.length,
    currentInningsScore: { ...currentInn, overs: oversStr, runRate },
    topBatters: Object.values(batters).sort((a, b) => b.runs - a.runs),
    topBowlers: Object.values(bowlers).sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded),
    recentWickets, 
    recentBalls,   
  };
}

export async function answerMatchQuestion(matchId, question) {
  const stats = await buildMatchStats(matchId);
  if (!stats) return 'Match not found.';
  if (stats.totalBallsRecorded === 0) return 'No balls have been bowled yet, so there is no match data to answer that.';

  const deterministicFallback = () => {
    const top = stats.topBatters[0];
    const topBowler = stats.topBowlers[0];
    const q = question.toLowerCase();
    if (q.includes('wicket') && stats.recentWickets?.length) {
      const lastW = stats.recentWickets[stats.recentWickets.length - 1];
      return `Last wicket: ${lastW.batter} dismissed by ${lastW.bowler} (${lastW.wicketType}) at over ${lastW.over}.`;
    }
    if (q.includes('run rate') || q.includes('crr')) {
      return `Current run rate is ${stats.currentInningsScore.runRate} (${stats.currentInningsScore.runs}/${stats.currentInningsScore.wickets} in ${stats.currentInningsScore.overs} ov).`;
    }
    if (q.includes('weather') || q.includes('toss') || q.includes('stadium')) {
      return 'I cannot answer that from the available match data.';
    }
    return `Score is ${stats.currentInningsScore.runs}/${stats.currentInningsScore.wickets} (${stats.currentInningsScore.overs} ov). Top scorer: ${top?.name || 'N/A'} (${top?.runs ?? 0} runs). Leading bowler: ${topBowler?.name || 'N/A'} (${topBowler?.wickets ?? 0} wkts).`;
  };

  if (!ai) return deterministicFallback();

  try {
    const res = await ai.models.generateContent({
      model: MODEL,
      contents: `You are Krikbuzz Live's match analyst.
RULES:
1. Answer ONLY using the JSON data below.
2. NEVER invent, guess, or extrapolate any number or fact not present in the JSON.
3. If the JSON does not contain the information needed to answer the question (e.g., weather, toss, stadium, career stats, future predictions), explicitly say: "I cannot answer that from the available match data."
4. Keep the answer concise (1-3 sentences).

MATCH DATA:
${JSON.stringify(stats)}

QUESTION: ${question}`,
      config: { maxOutputTokens: 150 },
    });

    return res.text?.trim() || 'I cannot answer that from the available match data.';
  } catch (err) {
    console.error('Ask LLM error (using deterministic fallback):', err.message);
    return deterministicFallback();
  }
}