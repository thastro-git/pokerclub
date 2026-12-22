import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { Server } from 'socket.io';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { q, tx, migrate, refundOpenSessions } from './db.js';
import { Table } from './poker/table.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET;
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
if (!JWT_SECRET) { console.error('JWT_SECRET não definida.'); process.exit(1); }

// ---------------- Mesas ----------------
const BRONZE = { sb: 5, bb: 10, minBuyin: 200, maxBuyin: 1000 };
const PRATA = { sb: 25, bb: 50, minBuyin: 1000, maxBuyin: 5000 };
const OURO = { sb: 100, bb: 200, minBuyin: 4000, maxBuyin: 20000 };
const TABLES = [
  // 6 lugares
  { id: 'bronze', name: 'Mesa Bronze', maxSeats: 6, ...BRONZE },
  { id: 'prata', name: 'Mesa Prata', maxSeats: 6, ...PRATA },
  { id: 'ouro', name: 'Mesa Ouro', maxSeats: 6, ...OURO },
  // 12 lugares
  { id: 'rubi', name: 'Mesa Rubi', maxSeats: 12, ...BRONZE },
  { id: 'safira', name: 'Mesa Safira', maxSeats: 12, ...PRATA },
  { id: 'diamante', name: 'Mesa Diamante', maxSeats: 12, ...OURO },
].map((c) => new Table(c));
const tableById = Object.fromEntries(TABLES.map((t) => [t.id, t]));

// Fila serial para operações de banco vindas das mesas (evita corridas)
let chain = Promise.resolve();
const enqueue = (fn) => (chain = chain.then(fn).catch((e) => console.error('DB queue', e)));

// ---------------- App ----------------
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '50kb' }));
app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: '5m' }));

const sign = (u) => jwt.sign({ id: u.id }, JWT_SECRET, { expiresIn: '30d' });
const pubUser = (u) => ({
  id: u.id, email: u.email, name: u.name, status: u.status, isAdmin: u.is_admin, balance: Number(u.balance_cents),
});
const toCents = (usd) => Math.round(Number(usd) * 100);

async function auth(req, res, next) {
  try {
    const token = (req.headers.authorization || '').replace('Bearer ', '');
    const { id } = jwt.verify(token, JWT_SECRET);
    const { rows } = await q('SELECT * FROM users WHERE id = $1', [id]);
    const u = rows[0];
    if (!u) return res.status(401).json({ error: 'Sessão inválida.' });
    if (u.status !== 'approved') return res.status(403).json({ error: u.status === 'blocked' ? 'Conta bloqueada.' : 'Conta aguardando aprovação do administrador.' });
    req.user = u;
    next();
  } catch {
    res.status(401).json({ error: 'Faça login novamente.' });
  }
}
const admin = (req, res, next) => (req.user.is_admin ? next() : res.status(403).json({ error: 'Apenas administrador.' }));
const wrap = (fn) => (req, res) => fn(req, res).catch((e) => { console.error(e); res.status(500).json({ error: 'Erro interno.' }); });

// limite simples de tentativas de login por IP
const attempts = new Map();
function rateLimit(req, res, next) {
  const k = req.ip;
  const now = Date.now();
  const a = (attempts.get(k) || []).filter((t) => now - t < 10 * 60 * 1000);
  if (a.length >= 20) return res.status(429).json({ error: 'Muitas tentativas. Aguarde alguns minutos.' });
  a.push(now);
  attempts.set(k, a);
  next();
}

app.post('/api/register', rateLimit, wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const name = String(req.body.name || '').trim().slice(0, 20);
  const password = String(req.body.password || '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'E-mail inválido.' });
  if (name.length < 2) return res.status(400).json({ error: 'Informe um apelido (mín. 2 letras).' });
  if (password.length < 6) return res.status(400).json({ error: 'A senha precisa de pelo menos 6 caracteres.' });
  const isAdmin = ADMIN_EMAIL && email === ADMIN_EMAIL;
  const hash = await bcrypt.hash(password, 10);
  try {
    const { rows } = await q(
      'INSERT INTO users (email, name, password_hash, status, is_admin) VALUES ($1,$2,$3,$4,$5) RETURNING *',
      [email, name, hash, isAdmin ? 'approved' : 'pending', !!isAdmin],
    );
    const u = rows[0];
    if (u.status === 'approved') return res.json({ token: sign(u), user: pubUser(u) });
    res.json({ pending: true, message: 'Cadastro enviado! Aguarde a aprovação do administrador para entrar.' });
  } catch (e) {
    if (e.code === '23505') return res.status(400).json({ error: 'Este e-mail já está cadastrado.' });
    throw e;
  }
}));

app.post('/api/login', rateLimit, wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const { rows } = await q('SELECT * FROM users WHERE email = $1', [email]);
  const u = rows[0];
  if (!u || !(await bcrypt.compare(String(req.body.password || ''), u.password_hash))) {
    return res.status(400).json({ error: 'E-mail ou senha incorretos.' });
  }
  if (u.status === 'pending') return res.status(403).json({ error: 'Sua conta ainda aguarda aprovação do administrador.' });
  if (u.status === 'blocked') return res.status(403).json({ error: 'Conta bloqueada. Fale com o administrador.' });
  res.json({ token: sign(u), user: pubUser(u) });
}));

app.get('/api/me', auth, wrap(async (req, res) => {
  const { rows } = await q('SELECT table_id, chips_cents FROM table_sessions WHERE user_id = $1', [req.user.id]);
  res.json({ user: pubUser(req.user), seated: rows[0] ? { tableId: rows[0].table_id, chips: Number(rows[0].chips_cents) } : null });
}));

app.get('/api/tables', auth, (req, res) => res.json(TABLES.map((t) => t.summary())));

app.get('/api/transactions', auth, wrap(async (req, res) => {
  const { rows } = await q('SELECT id, amount_cents, type, note, created_at FROM transactions WHERE user_id = $1 ORDER BY id DESC LIMIT 50', [req.user.id]);
  const reqs = await q('SELECT id, amount_cents, note, status, created_at FROM credit_requests WHERE user_id = $1 ORDER BY id DESC LIMIT 20', [req.user.id]);
  res.json({ transactions: rows.map((r) => ({ ...r, amount_cents: Number(r.amount_cents) })), requests: reqs.rows.map((r) => ({ ...r, amount_cents: Number(r.amount_cents) })) });
}));

app.post('/api/credit-requests', auth, wrap(async (req, res) => {
  const cents = toCents(req.body.amount);
  if (!Number.isFinite(cents) || cents < 100 || cents > 1000000) return res.status(400).json({ error: 'Valor entre US$ 1,00 e US$ 10.000,00.' });
  const open = await q(`SELECT count(*)::int n FROM credit_requests WHERE user_id = $1 AND status = 'pending'`, [req.user.id]);
  if (open.rows[0].n >= 3) return res.status(400).json({ error: 'Você já tem pedidos pendentes. Aguarde o administrador.' });
  await q('INSERT INTO credit_requests (user_id, amount_cents, note) VALUES ($1,$2,$3)', [req.user.id, cents, String(req.body.note || '').slice(0, 200)]);
  notifyAdmins();
  res.json({ ok: true });
}));

// ---------------- Admin ----------------
app.get('/api/admin/users', auth, admin, wrap(async (req, res) => {
  const { rows } = await q(`
    SELECT u.id, u.email, u.name, u.status, u.is_admin, u.balance_cents, u.created_at, s.table_id, s.chips_cents
    FROM users u LEFT JOIN table_sessions s ON s.user_id = u.id
    ORDER BY (u.status = 'pending') DESC, u.id DESC`);
  res.json(rows.map((r) => ({ ...r, balance_cents: Number(r.balance_cents), chips_cents: r.chips_cents == null ? null : Number(r.chips_cents) })));
}));

app.post('/api/admin/users/:id/status', auth, admin, wrap(async (req, res) => {
  const status = req.body.status;
  if (!['approved', 'blocked', 'pending'].includes(status)) return res.status(400).json({ error: 'Status inválido.' });
  const id = Number(req.params.id);
  if (id === req.user.id) return res.status(400).json({ error: 'Você não pode alterar a própria conta.' });
  await q('UPDATE users SET status = $1 WHERE id = $2', [status, id]);
  if (status === 'blocked') {
    for (const t of TABLES) t.leave(id);
    io.in('user:' + id).disconnectSockets(true);
  }
  res.json({ ok: true });
}));

async function adjustBalance(userId, cents, note, adminId) {
  return tx(async (c) => {
    const { rows } = await c.query(
      'UPDATE users SET balance_cents = balance_cents + $1 WHERE id = $2 AND balance_cents + $1 >= 0 RETURNING balance_cents',
      [cents, userId],
    );
    if (!rows[0]) throw Object.assign(new Error('saldo'), { userMsg: 'Saldo insuficiente para esse débito.' });
    await c.query('INSERT INTO transactions (user_id, amount_cents, type, note, by_admin) VALUES ($1,$2,$3,$4,$5)',
      [userId, cents, cents >= 0 ? 'credit' : 'debit', note, adminId]);
    return Number(rows[0].balance_cents);
  });
}

app.post('/api/admin/users/:id/credit', auth, admin, wrap(async (req, res) => {
  const cents = toCents(req.body.amount);
  if (!Number.isFinite(cents) || cents === 0 || Math.abs(cents) > 10000000) return res.status(400).json({ error: 'Valor inválido.' });
  try {
    const bal = await adjustBalance(Number(req.params.id), cents, String(req.body.note || 'Ajuste do administrador').slice(0, 200), req.user.id);
    pushBalance(Number(req.params.id), bal);
    res.json({ ok: true, balance: bal });
  } catch (e) {
    if (e.userMsg) return res.status(400).json({ error: e.userMsg });
    throw e;
  }
}));

app.get('/api/admin/requests', auth, admin, wrap(async (req, res) => {
  const { rows } = await q(`
    SELECT r.*, u.name, u.email FROM credit_requests r JOIN users u ON u.id = r.user_id
    ORDER BY (r.status = 'pending') DESC, r.id DESC LIMIT 50`);
  res.json(rows.map((r) => ({ ...r, amount_cents: Number(r.amount_cents) })));
}));

app.post('/api/admin/requests/:id/:decision', auth, admin, wrap(async (req, res) => {
  const { id, decision } = req.params;
  if (!['approve', 'reject'].includes(decision)) return res.status(400).json({ error: 'Decisão inválida.' });
  const { rows } = await q(`UPDATE credit_requests SET status = $1, decided_at = now() WHERE id = $2 AND status = 'pending' RETURNING *`,
    [decision === 'approve' ? 'approved' : 'rejected', Number(id)]);
  const r = rows[0];
  if (!r) return res.status(400).json({ error: 'Pedido já resolvido.' });
  if (decision === 'approve') {
    const bal = await adjustBalance(r.user_id, Number(r.amount_cents), `Pedido de crédito #${r.id} aprovado`, req.user.id);
    pushBalance(r.user_id, bal);
  }
  res.json({ ok: true });
}));

app.get('/api/admin/overview', auth, admin, wrap(async (req, res) => {
  const h = (await q('SELECT net_cents, hands FROM house WHERE id = 1')).rows[0];
  const b = (await q(`SELECT COALESCE(sum(balance_cents),0) bal, count(*) FILTER (WHERE status='pending') pend, count(*) users FROM users`)).rows[0];
  const s = (await q('SELECT COALESCE(sum(chips_cents),0) chips FROM table_sessions')).rows[0];
  const r = (await q(`SELECT count(*) n FROM credit_requests WHERE status='pending'`)).rows[0];
  res.json({
    houseNet: Number(h.net_cents), hands: Number(h.hands), balances: Number(b.bal), chipsOnTables: Number(s.chips),
    pendingUsers: Number(b.pend), users: Number(b.users), pendingRequests: Number(r.n),
  });
}));

app.get('/healthz', (req, res) => res.send('ok'));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

// ---------------- Socket.IO ----------------
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' }, pingInterval: 20000 });

function pushBalance(userId, balance) { io.to('user:' + userId).emit('balance', balance); }
function notifyAdmins() { io.to('admins').emit('admin:notify'); }

function broadcast(t) {
  const room = io.sockets.adapter.rooms.get('table:' + t.id);
  if (!room) return;
  for (const sid of room) {
    const s = io.sockets.sockets.get(sid);
    if (!s) continue;
    try { s.emit('state', t.publicState(s.data.user.id)); } catch (e) { console.error('broadcast', e); }
  }
}

for (const t of TABLES) {
  t.on('update', () => broadcast(t));
  t.on('handEnd', ({ stacks, houseDelta }) => enqueue(async () => {
    for (const st of stacks) {
      await q('UPDATE table_sessions SET chips_cents = $1, updated_at = now() WHERE user_id = $2', [st.chips, st.userId]);
    }
    await q('UPDATE house SET net_cents = net_cents + $1, hands = hands + 1 WHERE id = 1', [houseDelta]);
  }));
  t.on('cashout', ({ userId, chips }) => enqueue(async () => {
    const bal = await tx(async (c) => {
      const del = await c.query('DELETE FROM table_sessions WHERE user_id = $1 RETURNING 1', [userId]);
      if (!del.rows[0]) return null; // já devolvido
      const { rows } = await c.query('UPDATE users SET balance_cents = balance_cents + $1 WHERE id = $2 RETURNING balance_cents', [chips, userId]);
      if (chips > 0) {
        await c.query(`INSERT INTO transactions (user_id, amount_cents, type, note) VALUES ($1,$2,'cashout',$3)`,
          [userId, chips, `Saída da ${t.name}`]);
      }
      return Number(rows[0].balance_cents);
    });
    if (bal !== null) pushBalance(userId, bal);
    io.to('user:' + userId).emit('left', { tableId: t.id, chips });
  }));
}

io.use(async (socket, next) => {
  try {
    const { id } = jwt.verify(socket.handshake.auth?.token || '', JWT_SECRET);
    const { rows } = await q('SELECT id, name, status, is_admin FROM users WHERE id = $1', [id]);
    if (!rows[0] || rows[0].status !== 'approved') return next(new Error('unauthorized'));
    socket.data.user = rows[0];
    next();
  } catch {
    next(new Error('unauthorized'));
  }
});

io.on('connection', (socket) => {
  const u = socket.data.user;
  socket.join('user:' + u.id);
  if (u.is_admin) socket.join('admins');

  const reply = (cb, payload) => typeof cb === 'function' && cb(payload);

  socket.on('watch', (tableId) => {
    const t = tableById[tableId];
    if (!t) return;
    for (const r of socket.rooms) if (r.startsWith('table:')) socket.leave(r);
    socket.join('table:' + t.id);
    socket.emit('state', t.publicState(u.id));
  });

  socket.on('unwatch', () => {
    for (const r of socket.rooms) if (r.startsWith('table:')) socket.leave(r);
  });

  socket.on('sit', async ({ tableId, buyin } = {}, cb) => {
    const t = tableById[tableId];
    if (!t) return reply(cb, { error: 'Mesa não encontrada.' });
    const cents = Math.round(Number(buyin));
    if (!Number.isInteger(cents) || cents < t.minBuyin || cents > t.maxBuyin) return reply(cb, { error: 'Valor de entrada fora do limite da mesa.' });
    try {
      await tx(async (c) => {
        const ex = await c.query('SELECT table_id FROM table_sessions WHERE user_id = $1', [u.id]);
        if (ex.rows[0]) throw Object.assign(new Error(), { userMsg: 'Você já está sentado em uma mesa.' });
        const { rows } = await c.query(
          'UPDATE users SET balance_cents = balance_cents - $1 WHERE id = $2 AND balance_cents >= $1 AND status = \'approved\' RETURNING balance_cents',
          [cents, u.id],
        );
        if (!rows[0]) throw Object.assign(new Error(), { userMsg: 'Saldo insuficiente. Peça créditos na aba Carteira.' });
        await c.query('INSERT INTO table_sessions (user_id, table_id, chips_cents) VALUES ($1,$2,$3)', [u.id, t.id, cents]);
        await c.query(`INSERT INTO transactions (user_id, amount_cents, type, note) VALUES ($1,$2,'buyin',$3)`, [u.id, -cents, `Entrada na ${t.name}`]);
        pushBalance(u.id, Number(rows[0].balance_cents));
      });
    } catch (e) {
      return reply(cb, { error: e.userMsg || 'Erro ao sentar.' });
    }
    const r = t.sit(u.id, u.name, cents);
    if (r.error) t.emit('cashout', { userId: u.id, chips: cents });
    reply(cb, r);
  });

  socket.on('leave', (tableId) => tableById[tableId]?.leave(u.id));
  socket.on('sitback', (tableId) => tableById[tableId]?.sitBack(u.id));
  socket.on('action', ({ tableId, type, amount } = {}, cb) => {
    const t = tableById[tableId];
    if (!t) return reply(cb, { error: 'Mesa não encontrada.' });
    reply(cb, t.humanAction(u.id, { type, amount }));
  });
});

// ---------------- Início ----------------
await migrate();
if (ADMIN_EMAIL) await q(`UPDATE users SET is_admin = true, status = 'approved' WHERE email = $1`, [ADMIN_EMAIL]);
await refundOpenSessions();
server.listen(PORT, () => console.log(`Poker Club rodando na porta ${PORT}`));

// desligamento: devolve fichas dos jogadores sentados
async function shutdown() {
  console.log('Encerrando: devolvendo fichas...');
  server.close();
  await chain;
  try { await refundOpenSessions(); } catch (e) { console.error(e); }
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('uncaughtException', (e) => console.error('uncaught', e));
process.on('unhandledRejection', (e) => console.error('unhandled', e));
process.on('SIGINT', shutdown);
