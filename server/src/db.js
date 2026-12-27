import pg from 'pg';
import fs from 'fs';
import path from 'path';
import bcrypt from 'bcryptjs';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL?.includes('localhost') ? false : { rejectUnauthorized: false },
});

export async function initDb() {
  const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  await pool.query(sql);

  // Seed always-live demo match
  await pool.query(
    `INSERT INTO matches (id, title, team_a, team_b, status)
     VALUES ('demo', 'IND vs AUS · Live T20', 'India', 'Australia', 'live')
     ON CONFLICT (id) DO NOTHING`
  );

  // Seed admin user
  const adminEmail = process.env.ADMIN_EMAIL || 'admin@krikbuzz.live';
  const adminPass = process.env.ADMIN_PASSWORD || 'admin123';
  const hash = await bcrypt.hash(adminPass, 10);
  await pool.query(
    `INSERT INTO users (name, email, password_hash, role)
     VALUES ('Match Admin', $1, $2, 'admin')
     ON CONFLICT (email) DO NOTHING`,
    [adminEmail, hash]
  );
}