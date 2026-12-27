
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  team_a TEXT NOT NULL,
  team_b TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'live',
  current_innings INT NOT NULL DEFAULT 1,
  current_over INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS balls (
  id SERIAL PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  seq INT NOT NULL,
  innings INT NOT NULL DEFAULT 1,
  over_num INT NOT NULL,
  ball_in_over INT NOT NULL,
  is_legal BOOLEAN NOT NULL DEFAULT TRUE,
  runs INT NOT NULL DEFAULT 0,
  extra_runs INT NOT NULL DEFAULT 0,
  extra_type TEXT, -- 'wide' | 'noball' | 'bye' | 'legbye' | NULL
  is_wicket BOOLEAN NOT NULL DEFAULT FALSE,
  wicket_type TEXT,
  striker TEXT NOT NULL,
  bowler TEXT NOT NULL,
  commentary TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(match_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_balls_match_seq ON balls(match_id, seq);

CREATE TABLE IF NOT EXISTS predictions (
  id SERIAL PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  innings INT NOT NULL,
  over_num INT NOT NULL,
  bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  points_awarded INT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(match_id, user_id, innings, over_num)
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id SERIAL PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_name TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);