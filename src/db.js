import pg from 'pg';

const { Pool } = pg;

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL não definida.');
  process.exit(1);
}

export const pool = new Pool({
  connectionString: url,
  ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : false,
  max: 10,
});

export const q = (text, params) => pool.query(text, params);

export async function tx(fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

export async function migrate() {
  await q(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',      -- pending | approved | blocked
      is_admin BOOLEAN NOT NULL DEFAULT false,
      balance_cents BIGINT NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS transactions (
      id SERIAL PRIMARY KEY,
      user_id INT NOT NULL REFERENCES users(id),
      amount_cents BIGINT NOT NULL,
      type TEXT NOT NULL,          -- credit | debit | buyin | cashout | refund
      note TEXT,
      by_admin INT REFERENCES users(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS credit_requests (
      id SERIAL PRIMARY KEY,
      user_id INT NOT NULL REFERENCES users(id),
      amount_cents BIGINT NOT NULL,
      note TEXT,
      status TEXT NOT NULL DEFAULT 'pending',      -- pending | approved | rejected
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      decided_at TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS table_sessions (
      user_id INT PRIMARY KEY REFERENCES users(id),
      table_id TEXT NOT NULL,
      chips_cents BIGINT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS house (
      id INT PRIMARY KEY DEFAULT 1,
      net_cents BIGINT NOT NULL DEFAULT 0,
      hands BIGINT NOT NULL DEFAULT 0
    );
    INSERT INTO house (id) VALUES (1) ON CONFLICT DO NOTHING;
    CREATE INDEX IF NOT EXISTS tx_user_idx ON transactions(user_id, created_at DESC);
  `);
}

/** Na inicialização, devolve ao saldo as fichas que estavam em mesas (ex.: após reinício do servidor). */
export async function refundOpenSessions() {
  const { rows } = await q('SELECT * FROM table_sessions');
  for (const s of rows) {
    await tx(async (c) => {
      await c.query('UPDATE users SET balance_cents = balance_cents + $1 WHERE id = $2', [s.chips_cents, s.user_id]);
      await c.query(`INSERT INTO transactions (user_id, amount_cents, type, note) VALUES ($1, $2, 'refund', $3)`,
        [s.user_id, s.chips_cents, 'Fichas devolvidas após reinício do servidor']);
      await c.query('DELETE FROM table_sessions WHERE user_id = $1', [s.user_id]);
    });
  }
  if (rows.length) console.log(`Devolvidas fichas de ${rows.length} sessão(ões) aberta(s).`);
}
