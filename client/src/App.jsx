import { useEffect, useMemo, useRef, useState } from 'react';

const MATCH_ID = 'demo';

function computeScore(balls) {
  if (!balls.length) {
    return { innings: 1, runs: 0, wickets: 0, overs: '0.0', rr: '0.00', currentOver: 1 };
  }
  const latestInnings = balls[balls.length - 1].innings;
  const innBalls = balls.filter((b) => b.innings === latestInnings);
  let runs = 0;
  let wickets = 0;
  let legal = 0;

  for (const b of innBalls) {
    runs += b.runs + b.extra_runs;
    if (b.is_wicket) wickets += 1;
    if (b.is_legal) legal += 1;
  }

  const overs = `${Math.floor(legal / 6)}.${legal % 6}`;
  const rr = legal > 0 ? ((runs / legal) * 6).toFixed(2) : '0.00';
  const currentOver = Math.floor(legal / 6) + 1;
  return { innings: latestInnings, runs, wickets, overs, rr, currentOver };
}

export default function App() {
  const [token, setToken] = useState(() => localStorage.getItem('kb_token') || '');
  const [user, setUser] = useState(() => JSON.parse(localStorage.getItem('kb_user') || 'null'));
  const [authMode, setAuthMode] = useState('login');
  const [authForm, setAuthForm] = useState({ name: '', email: '', password: '' });
  const [authError, setAuthError] = useState('');

  const [balls, setBalls] = useState([]);
  const [wsStatus, setWsStatus] = useState('connecting');
  const [tab, setTab] = useState('feed');

  const [predStatus, setPredStatus] = useState('');
  const [leaderboard, setLeaderboard] = useState([]);

  const [chatMsgs, setChatMsgs] = useState([]);
  const [chatInput, setChatInput] = useState('');
  const [chatError, setChatError] = useState('');

  const [askInput, setAskInput] = useState('');
  const [askAnswer, setAskAnswer] = useState('');
  const [askLoading, setAskLoading] = useState(false);
  const [listening, setListening] = useState(false);

  const lastSeqRef = useRef(0);
  const score = useMemo(() => computeScore(balls), [balls]);

  const fetchLeaderboard = async () => {
    try {
      const res = await fetch(`/api/matches/${MATCH_ID}/leaderboard`);
      if (res.ok) setLeaderboard((await res.json()).leaderboard || []);
    } catch {
      // Ignore transient network errors
    }
  };

  useEffect(() => {
    fetch(`/api/matches/${MATCH_ID}/chat`)
      .then((r) => r.json())
      .then((d) => setChatMsgs(d.messages || []))
      .catch(() => {});
    fetchLeaderboard();
  }, []);

  // Auto-reconnecting WebSocket with strict seq replay
  useEffect(() => {
    let ws;
    let retryTimer;
    let unmounted = false;

    const connect = () => {
      setWsStatus('connecting');
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/ws?matchId=${MATCH_ID}&since=${lastSeqRef.current}`;
      ws = new WebSocket(url);

      ws.onopen = () => setWsStatus('live');
      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'ball') {
          lastSeqRef.current = Math.max(lastSeqRef.current, msg.seq);
          setBalls((prev) => (prev.some((b) => b.seq === msg.seq) ? prev : [...prev, msg]));
        } else if (msg.type === 'commentary') {
          setBalls((prev) => prev.map((b) => (b.seq === msg.seq ? { ...b, commentary: msg.commentary } : b)));
        } else if (msg.type === 'chat') {
          setChatMsgs((prev) => [...prev.slice(-49), msg.message]);
        } else if (msg.type === 'over_scored') {
          fetchLeaderboard();
        }
      };
      ws.onclose = () => {
        setWsStatus('reconnecting');
        if (!unmounted) retryTimer = setTimeout(connect, 1500);
      };
    };

    connect();
    return () => {
      unmounted = true;
      clearTimeout(retryTimer);
      ws?.close();
    };
  }, []);

  const handleAuth = async (e) => {
    e.preventDefault();
    setAuthError('');
    const endpoint = authMode === 'signup' ? '/api/auth/signup' : '/api/auth/login';
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(authForm),
    });
    const data = await res.json();
    if (!res.ok) return setAuthError(data.error || 'Authentication failed');
    localStorage.setItem('kb_token', data.token);
    localStorage.setItem('kb_user', JSON.stringify(data.user));
    setToken(data.token);
    setUser(data.user);
  };

  const logout = () => {
    localStorage.removeItem('kb_token');
    localStorage.removeItem('kb_user');
    setToken('');
    setUser(null);
  };

  const submitPrediction = async (bucket) => {
    if (!token) return setPredStatus('Please log in first to submit a prediction.');
    const targetOver = score.currentOver + 1;
    const res = await fetch(`/api/matches/${MATCH_ID}/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ innings: score.innings, over: targetOver, bucket }),
    });
    const data = await res.json();
    setPredStatus(res.ok ? `Locked ${bucket} for Over ${targetOver}!` : data.error || 'Prediction failed');
  };

  const sendChat = async (e) => {
    e.preventDefault();
    if (!chatInput.trim() || !token) return;
    setChatError('');
    const res = await fetch(`/api/matches/${MATCH_ID}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ text: chatInput }),
    });
    const data = await res.json();
    if (!res.ok) return setChatError(data.error || 'Message blocked');
    setChatInput('');
  };

  const askMatch = async (questionText) => {
    const q = (questionText ?? askInput).trim();
    if (!q) return;
    setAskLoading(true);
    setAskAnswer('');
    try {
      const res = await fetch(`/api/matches/${MATCH_ID}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: q }),
      });
      const data = await res.json();
      setAskAnswer(data.answer || data.error || 'No response');
    } catch {
      setAskAnswer('Network error asking the match.');
    } finally {
      setAskLoading(false);
    }
  };

  // Bonus: Voice "Ask the Match" via browser Web Speech API
  const startVoiceAsk = () => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return setAskAnswer('Voice input is not supported in this browser.');
    const rec = new SR();
    rec.lang = 'en-IN';
    rec.onstart = () => setListening(true);
    rec.onend = () => setListening(false);
    rec.onresult = (e) => {
      const transcript = e.results[0][0].transcript;
      setAskInput(transcript);
      askMatch(transcript);
    };
    rec.start();
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 max-w-md mx-auto flex flex-col">
      {/* Sticky Live Scoreboard */}
      <header className="sticky top-0 z-20 bg-slate-900 border-b border-slate-800 p-4">
        <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
          <span className="font-semibold text-emerald-400">KRIKBUZZ LIVE · IND vs AUS</span>
          <span aria-live="polite" className="uppercase tracking-wide">
            ● {wsStatus}
          </span>
        </div>
        <div className="flex items-baseline justify-between" aria-live="polite">
          <div className="text-3xl font-bold">
            {score.runs}/{score.wickets}
            <span className="text-sm font-normal text-slate-400 ml-2">({score.overs} ov)</span>
          </div>
          <div className="text-right text-xs text-slate-300">
            <div>Inn {score.innings}</div>
            <div>CRR {score.rr}</div>
          </div>
        </div>

        {user ? (
          <div className="mt-2 flex items-center justify-between text-xs text-slate-400">
            <span>Signed in as {user.name} ({user.role})</span>
            <button onClick={logout} className="underline text-rose-400">Logout</button>
          </div>
        ) : (
          <form onSubmit={handleAuth} className="mt-3 flex flex-col gap-2 text-xs">
            <div className="flex gap-2">
              {authMode === 'signup' && (
                <input
                  aria-label="Name"
                  placeholder="Name"
                  className="bg-slate-800 px-2 py-1.5 rounded flex-1"
                  value={authForm.name}
                  onChange={(e) => setAuthForm({ ...authForm, name: e.target.value })}
                  required
                />
              )}
              <input
                aria-label="Email"
                type="email"
                placeholder="Email"
                className="bg-slate-800 px-2 py-1.5 rounded flex-1"
                value={authForm.email}
                onChange={(e) => setAuthForm({ ...authForm, email: e.target.value })}
                required
              />
              <input
                aria-label="Password"
                type="password"
                placeholder="Password"
                className="bg-slate-800 px-2 py-1.5 rounded flex-1"
                value={authForm.password}
                onChange={(e) => setAuthForm({ ...authForm, password: e.target.value })}
                required
              />
            </div>
            <div className="flex items-center justify-between">
              <button type="submit" className="bg-emerald-600 px-3 py-1 rounded font-medium">
                {authMode === 'signup' ? 'Sign Up' : 'Log In'}
              </button>
              <button
                type="button"
                onClick={() => setAuthMode(authMode === 'login' ? 'signup' : 'login')}
                className="underline text-slate-400"
              >
                {authMode === 'login' ? 'Need an account?' : 'Have an account?'}
              </button>
            </div>
            {authError && <p role="alert" className="text-rose-400">{authError}</p>}
          </form>
        )}
      </header>

      {/* Navigation Tabs */}
      <nav aria-label="Match sections" className="grid grid-cols-4 bg-slate-900 border-b border-slate-800 text-xs font-medium">
        {['feed', 'predict', 'chat', 'ask'].map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`py-2.5 uppercase ${tab === t ? 'text-emerald-400 border-b-2 border-emerald-400' : 'text-slate-400'}`}
          >
            {t}
          </button>
        ))}
      </nav>

      {/* Main Content */}
      <main className="flex-1 p-4 space-y-3 overflow-y-auto">
        {tab === 'feed' && (
          <section aria-label="Ball by ball feed" className="space-y-2">
            {balls.length === 0 ? (
              <p className="text-sm text-slate-400 text-center py-8">Waiting for live deliveries…</p>
            ) : (
              [...balls].reverse().slice(0, 30).map((b) => (
                <article key={b.seq} className="bg-slate-900 border border-slate-800 rounded-lg p-3">
                  <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
                    <span>Over {b.over_num - 1}.{b.ball_in_over} · {b.bowler} to {b.striker}</span>
                    <span className={`px-2 py-0.5 rounded font-bold ${b.is_wicket ? 'bg-rose-600 text-white' : b.runs >= 4 ? 'bg-emerald-600 text-white' : 'bg-slate-800'}`}>
                      {b.is_wicket ? 'W' : b.extra_type ? `${b.runs + b.extra_runs} ${b.extra_type}` : b.runs}
                    </span>
                  </div>
                  <p className="text-sm text-slate-200">{b.commentary || 'Generating AI commentary…'}</p>
                </article>
              ))
            )}
          </section>
        )}

        {tab === 'predict' && (
          <section className="space-y-4">
            <div className="bg-slate-900 border border-slate-800 rounded-lg p-3">
              <h2 className="text-sm font-semibold mb-1">Predict Over {score.currentOver + 1} Runs</h2>
              <p className="text-xs text-slate-400 mb-3">10 pts exact · 3 pts adjacent · Locks when over starts</p>
              <div className="grid grid-cols-3 gap-2">
                {['0-5', '6-10', '11+'].map((bucket) => (
                  <button
                    key={bucket}
                    onClick={() => submitPrediction(bucket)}
                    className="bg-slate-800 hover:bg-emerald-700 py-2 rounded font-semibold text-sm"
                  >
                    {bucket}
                  </button>
                ))}
              </div>
              {predStatus && <p role="status" className="text-xs text-emerald-400 mt-2">{predStatus}</p>}
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-lg p-3">
              <h2 className="text-sm font-semibold mb-2">Live Leaderboard</h2>
              {leaderboard.length === 0 ? (
                <p className="text-xs text-slate-400">No scored predictions yet.</p>
              ) : (
                <ul className="space-y-1.5 text-sm">
                  {leaderboard.map((row, idx) => (
                    <li key={row.user_id} className="flex justify-between border-b border-slate-800 pb-1">
                      <span>#{idx + 1} {row.name}</span>
                      <span className="font-bold text-emerald-400">{row.points} pts</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        )}

        {tab === 'chat' && (
          <section className="flex flex-col gap-3">
            <div className="space-y-2 max-h-96 overflow-y-auto">
              {chatMsgs.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-6">No fan messages yet. Say hello!</p>
              ) : (
                chatMsgs.map((m) => (
                  <div key={m.id} className="bg-slate-900 rounded p-2 text-sm">
                    <span className="font-semibold text-emerald-400 mr-2">{m.user_name}:</span>
                    <span>{m.text}</span>
                  </div>
                ))
              )}
            </div>
            <form onSubmit={sendChat} className="flex gap-2">
              <input
                aria-label="Chat message"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder={token ? 'Cheer for your team…' : 'Log in to chat'}
                disabled={!token}
                className="flex-1 bg-slate-900 border border-slate-800 rounded px-3 py-2 text-sm"
              />
              <button type="submit" disabled={!token} className="bg-emerald-600 px-4 rounded text-sm font-medium disabled:opacity-50">
                Send
              </button>
            </form>
            {chatError && <p role="alert" className="text-xs text-rose-400">{chatError}</p>}
          </section>
        )}

        {tab === 'ask' && (
          <section className="space-y-3">
            <p className="text-xs text-slate-400">
              Ask grounded questions like "Who is the top scorer?" or "What is the current run rate?"
            </p>
            <div className="flex gap-2">
              <input
                aria-label="Ask the match"
                value={askInput}
                onChange={(e) => setAskInput(e.target.value)}
                placeholder="Ask about the match…"
                className="flex-1 bg-slate-900 border border-slate-800 rounded px-3 py-2 text-sm"
              />
              <button
                type="button"
                onClick={startVoiceAsk}
                aria-label="Voice ask"
                className={`px-3 rounded text-sm ${listening ? 'bg-rose-600' : 'bg-slate-800'}`}
              >
                {listening ? '●' : '🎤'}
              </button>
              <button
                type="button"
                onClick={() => askMatch()}
                disabled={askLoading}
                className="bg-emerald-600 px-4 rounded text-sm font-medium"
              >
                Ask
              </button>
            </div>
            {askLoading && <p className="text-xs text-slate-400">Checking match data…</p>}
            {askAnswer && (
              <div role="status" className="bg-slate-900 border border-slate-800 rounded-lg p-3 text-sm">
                {askAnswer}
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  );
}