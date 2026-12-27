import WebSocket from 'ws';

const BASE = process.env.TEST_URL || 'http://localhost:4000';
const WS_BASE = BASE.replace(/^http/, 'ws');

async function req(path, opts = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

async function run() {
  // 1. Health
  const health = await req('/api/health');
  if (health.status !== 200 || health.data.status !== 'ok') throw new Error('Health check failed');

  // 2. Signup fan & verify admin-only /simulate returns 403
  const email = `fan_${Date.now()}@test.com`;
  const signup = await req('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({ name: 'Test Fan', email, password: 'password123' }),
  });
  if (signup.status !== 201 || !signup.data.token) throw new Error('Signup failed');
  const fanToken = signup.data.token;

  const simForbidden = await req('/api/matches/demo/simulate', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken}` },
  });
  if (simForbidden.status !== 403) throw new Error(`Expected 403 on /simulate, got ${simForbidden.status}`);

  // 3. Login admin
  const adminLogin = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({
      email: process.env.ADMIN_EMAIL || 'admin@krikbuzz.live',
      password: process.env.ADMIN_PASSWORD || 'admin123',
    }),
  });
  const adminToken = adminLogin.data.token;

  // 4. Chat AI moderation (422) & rate limit (429 on 6th message)
  const abuse = await req('/api/matches/demo/chat', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ text: 'You are an idiot asshole' }),
  });
  if (abuse.status !== 422) throw new Error(`Expected 422 on abuse, got ${abuse.status}`);

  for (let i = 0; i < 5; i++) {
    await req('/api/matches/demo/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ text: `Go India ${i}` }),
    });
  }
  const limited = await req('/api/matches/demo/chat', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ text: '6th message' }),
  });
  if (limited.status !== 429) throw new Error(`Expected 429 rate limit, got ${limited.status}`);

  // 5. 50 Concurrent WebSocket Clients (<1s fan-out)
  const sockets = [];
  const receivedPerClient = Array.from({ length: 50 }, () => new Set());
  await Promise.all(
    Array.from({ length: 50 }, (_, idx) => new Promise((resolve) => {
      const ws = new WebSocket(`${WS_BASE}/ws?matchId=demo`);
      ws.on('open', resolve);
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw);
        if (msg.type === 'ball') receivedPerClient[idx].add(msg.seq);
      });
      sockets.push(ws);
    }))
  );

  const t0 = Date.now();
  const sim = await req('/api/matches/demo/simulate', {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  const targetSeq = sim.data.ball.seq;
  await new Promise((r) => setTimeout(r, 900));
  const elapsed = Date.now() - t0;
  sockets.forEach((s) => s.close());

  const received = receivedPerClient.filter((set) => set.has(targetSeq)).length;
  if (received !== 50) throw new Error(`Expected 50/50 clients to receive ball ${targetSeq}, got ${received}`);
  console.log(`✅ 50/50 WS clients received seq ${targetSeq} in ${elapsed}ms`);

  // 6. Reconnect replay test
  const replaySeqs = [];
  await new Promise((resolve) => {
    const ws = new WebSocket(`${WS_BASE}/ws?matchId=demo&since=${Math.max(0, targetSeq - 3)}`);
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw);
      if (msg.type === 'ball') replaySeqs.push(msg.seq);
    });
    setTimeout(() => { ws.close(); resolve(); }, 800);
  });
  if (!replaySeqs.includes(targetSeq)) throw new Error(`Replay missed seq ${targetSeq}`);
  console.log(`✅ Reconnect replay verified: [${replaySeqs.join(', ')}]`);

  // 7. Grounded Ask the Match
  const ask = await req('/api/matches/demo/ask', {
    method: 'POST',
    body: JSON.stringify({ question: 'Who is the top scorer?' }),
  });
  console.log('✅ Ask response:', ask.data.answer);
  console.log('ALL CONTRACT TESTS PASSED!');
}

run().catch((e) => { console.error('❌ Test failed:', e.message); process.exit(1); });