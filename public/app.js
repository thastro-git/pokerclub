/* Poker Club — cliente */
(() => {
  'use strict';

  // ---------------- utilidades ----------------
  const $ = (s, r = document) => r.querySelector(s);
  const app = $('#app');
  const money = (c) => '$' + (Number(c || 0) / 100).toFixed(2);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const fmtDate = (d) => new Date(d).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

  const S = {
    token: localStorage.getItem('pc_token'),
    user: null,
    tab: 'mesas',
    tables: [],
    seated: null, // {tableId, chips}
    table: null, // id da mesa aberta
    ts: null, // estado da mesa
    socket: null,
    clockSkew: 0,
    raiseTo: null,
    actionKey: '',
    adminBadge: 0,
  };

  function toast(msg, err = false) {
    const t = $('#toast');
    t.textContent = msg;
    t.className = 'show' + (err ? ' err' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => (t.className = ''), 3200);
  }

  async function api(path, body, method) {
    const res = await fetch('/api' + path, {
      method: method || (body ? 'POST' : 'GET'),
      headers: { 'Content-Type': 'application/json', ...(S.token ? { Authorization: 'Bearer ' + S.token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) { logout(); throw new Error(data.error || 'Sessão expirada.'); }
    if (!res.ok) throw new Error(data.error || 'Erro de conexão.');
    return data;
  }

  // ---------------- cartas ----------------
  const SUIT = { s: '♠', h: '♥', d: '♦', c: '♣' };
  function card(code, cls = '') {
    if (code === null) return `<div class="pc back ${cls}"></div>`;
    if (!code) return `<div class="pc empty ${cls}"></div>`;
    const r = code[0] === 'T' ? '10' : code[0];
    const s = code[1];
    const red = s === 'h' || s === 'd' ? 'red' : '';
    return `<div class="pc ${red} ${cls}"><span class="r">${r}</span><span class="s1">${SUIT[s]}</span><span class="s2">${SUIT[s]}</span></div>`;
  }
  const cards = (str, hl = '') => str.split(' ').map((c, i) => card(c, hl.includes(i) ? 'hl' : (hl && 'dim'))).join('');

  // ---------------- som ----------------
  let actx;
  function beep(freq = 880, dur = 0.12) {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      const o = actx.createOscillator();
      const g = actx.createGain();
      o.frequency.value = freq;
      g.gain.setValueAtTime(0.08, actx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + dur);
      o.connect(g).connect(actx.destination);
      o.start();
      o.stop(actx.currentTime + dur);
    } catch {}
  }

  // ---------------- sessão ----------------
  function logout() {
    localStorage.removeItem('pc_token');
    S.token = null;
    S.user = null;
    S.socket?.disconnect();
    S.socket = null;
    S.table = null;
    renderAuth();
  }

  async function boot() {
    if (!S.token) return renderAuth();
    try {
      const me = await api('/me');
      S.user = me.user;
      S.seated = me.seated;
      connectSocket();
      if (S.seated) openTable(S.seated.tableId);
      else renderShell();
    } catch (e) {
      renderAuth(e.message);
    }
  }

  function connectSocket() {
    if (S.socket) return;
    const sock = io({ auth: { token: S.token }, transports: ['websocket', 'polling'] });
    S.socket = sock;
    sock.on('connect', () => { if (S.table) sock.emit('watch', S.table); });
    sock.on('connect_error', (e) => { if (e.message === 'unauthorized') logout(); });
    sock.on('balance', (b) => { if (S.user) { S.user.balance = b; updateBalance(); } });
    sock.on('state', (st) => {
      if (st.id !== S.table) return;
      S.clockSkew = st.serverNow - Date.now();
      const prevTurn = S.ts?.me?.myTurn;
      const prevExtra = S.ts?.me?.myTurn && S.ts?.inExtra;
      S.ts = st;
      S.seated = st.me ? { tableId: st.id, chips: st.seats[st.me.seat]?.chips } : st.queuedMe ? { tableId: st.id, chips: 0, queued: true } : (S.seated?.tableId === st.id ? null : S.seated);
      renderTable();
      if (st.me?.myTurn && !prevTurn) { beep(988); navigator.vibrate?.(120); }
      if (st.me?.myTurn && st.inExtra && !prevExtra) {
        beep(1320, 0.15); setTimeout(() => beep(1320, 0.15), 220); setTimeout(() => beep(1320, 0.25), 440);
        navigator.vibrate?.([200, 100, 200, 100, 400]);
        toast('⏰ TEMPO EXTRA! Você tem 10 segundos para jogar.', true);
      }
    });
    sock.on('left', ({ tableId, chips }) => {
      if (S.seated?.tableId === tableId) S.seated = null;
      toast(`Você saiu da mesa com ${money(chips)} — creditado no saldo.`);
      if (S.table === tableId) renderTable();
    });
    sock.on('admin:notify', () => { S.adminBadge++; if (!S.table) renderShell(); });
  }

  // ---------------- tela de login ----------------
  function renderAuth(msg = '', mode = 'login') {
    app.innerHTML = `
      <div class="auth">
        <div class="brand">
          <img src="/icon.svg" alt="" />
          <h1>Poker <b>Club</b></h1>
          <div class="suits">♠ ♥ ♦ ♣</div>
        </div>
        <div class="card-box">
          <div class="tabs2">
            <button data-m="login" class="${mode === 'login' ? 'on' : ''}">Entrar</button>
            <button data-m="register" class="${mode === 'register' ? 'on' : ''}">Criar conta</button>
          </div>
          ${msg ? `<div class="notice">${esc(msg)}</div>` : ''}
          <form id="authf">
            ${mode === 'register' ? `<label class="field"><span>Apelido na mesa</span><input class="input" name="name" maxlength="20" required autocomplete="nickname" /></label>` : ''}
            <label class="field"><span>E-mail</span><input class="input" type="email" name="email" required autocomplete="email" /></label>
            <label class="field"><span>Senha</span><input class="input" type="password" name="password" required minlength="6" autocomplete="${mode === 'login' ? 'current-password' : 'new-password'}" /></label>
            <button class="btn primary block" type="submit">${mode === 'login' ? 'Entrar' : 'Criar conta'}</button>
          </form>
          ${mode === 'register' ? '<p class="muted small center">Novas contas precisam ser aprovadas pelo administrador.</p>' : ''}
        </div>
      </div>`;
    app.querySelectorAll('[data-m]').forEach((b) => (b.onclick = () => renderAuth('', b.dataset.m)));
    $('#authf').onsubmit = async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      const btn = e.target.querySelector('button');
      btn.disabled = true;
      try {
        const r = await api(mode === 'login' ? '/login' : '/register', f);
        if (r.pending) return renderAuth(r.message, 'login');
        S.token = r.token;
        localStorage.setItem('pc_token', r.token);
        boot();
      } catch (err) {
        renderAuth(err.message, mode);
      }
    };
  }

  // ---------------- shell com abas ----------------
  const TABS = [
    { id: 'mesas', ic: '♠', label: 'Mesas' },
    { id: 'carteira', ic: '💰', label: 'Carteira' },
    { id: 'regras', ic: '📖', label: 'Regras' },
    { id: 'admin', ic: '⚙️', label: 'Admin', admin: true },
  ];

  function renderShell() {
    S.table = null;
    S.ts = null;
    const tabs = TABS.filter((t) => !t.admin || S.user.isAdmin);
    app.innerHTML = `
      <div class="shell">
        <div class="topbar">
          <div class="logo">Poker <b>Club</b></div>
          <div class="balance-pill"><small>Saldo</small><span id="bal">${money(S.user.balance)}</span></div>
          <button class="btn sm ghost" id="logout" title="Sair">⎋</button>
        </div>
        <div class="content" id="content"></div>
        <nav class="nav">
          ${tabs.map((t) => `<button data-tab="${t.id}" class="${S.tab === t.id ? 'on' : ''}"><span class="ic">${t.ic}</span>${t.label}${t.id === 'admin' && S.adminBadge ? `<span class="dot">${S.adminBadge}</span>` : ''}</button>`).join('')}
        </nav>
      </div>`;
    $('#logout').onclick = () => { if (confirm('Sair da conta?')) logout(); };
    app.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => { S.tab = b.dataset.tab; if (S.tab === 'admin') S.adminBadge = 0; renderShell(); }));
    const c = $('#content');
    ({ mesas: renderLobby, carteira: renderWallet, regras: renderRules, admin: renderAdmin })[S.tab](c);
    window.scrollTo(0, 0);
  }

  function updateBalance() {
    const b = $('#bal');
    if (b) b.textContent = money(S.user.balance);
    const wb = $('#wbal');
    if (wb) wb.textContent = money(S.user.balance);
  }

  // ---------------- lobby ----------------
  async function renderLobby(c) {
    c.innerHTML = `<h2 class="title">Mesas</h2><div id="tl" class="muted">Carregando…</div>`;
    try {
      S.tables = await api('/tables');
      const me = await api('/me');
      S.user = me.user; S.seated = me.seated; updateBalance();
    } catch (e) { return toast(e.message, true); }
    const seatedT = S.seated && S.tables.find((t) => t.id === S.seated.tableId);
    $('#tl').outerHTML = `
      ${seatedT ? `<div class="seated-banner"><div class="grow"><b>Você está na ${esc(seatedT.name)}</b><div class="small muted">Fichas: ${money(S.seated.chips)}</div></div><button class="btn green sm" data-open="${seatedT.id}">Voltar</button></div>` : ''}
      ${S.user.balance < 200 && !S.seated ? `<div class="notice">Seu saldo está baixo. Vá em <b>Carteira</b> para pedir créditos ao administrador.</div>` : ''}
      ${[6, 12].map((n) => `<h3>Mesas de ${n} lugares</h3>` + S.tables.filter((t) => t.maxSeats === n).map((t) => `
        <div class="tcard ${t.id}">
          <h4>${esc(t.name)}</h4>
          <div class="muted small">Texas Hold'em No-Limit · ${t.maxSeats} lugares</div>
          <div class="meta">
            <div>Blinds<b>${money(t.sb)} / ${money(t.bb)}</b></div>
            <div>Entrada<b>${money(t.minBuyin)} – ${money(t.maxBuyin)}</b></div>
            <div>Na mesa<b>${t.humans.length} 👤 · ${t.bots} 🤖 <span class="muted" style="font-weight:500">/ ${t.maxSeats}</span></b></div>
          </div>
          ${t.humans.length ? `<div style="margin-bottom:12px">${t.humans.map((n) => `<span class="chip-tag">👤 ${esc(n)}</span>`).join('')}</div>` : ''}
          <button class="btn primary block" data-open="${t.id}">${S.seated?.tableId === t.id ? 'Voltar à mesa' : 'Abrir mesa'}</button>
        </div>`).join('')).join('')}
      <p class="muted small center">As mesas começam cheias de bots. Quando um jogador real entra, um bot sai.<br/>Quem perde tudo sai e o lugar fica vazio.<br/>Valores em dólar (US$). 1 crédito = US$ 1,00.</p>`;
    c.querySelectorAll('[data-open]').forEach((b) => (b.onclick = () => openTable(b.dataset.open)));
  }

  // ---------------- carteira ----------------
  async function renderWallet(c) {
    c.innerHTML = `
      <h2 class="title">Carteira</h2>
      <div class="panel big-balance">
        <div class="muted small">Saldo disponível</div>
        <div class="v" id="wbal">${money(S.user.balance)}</div>
        ${S.seated ? `<div class="small muted">+ ${money(S.seated.chips)} em fichas na mesa</div>` : ''}
      </div>
      <div class="panel">
        <h3 style="margin-top:0">Pedir créditos</h3>
        <p class="muted small">Faça o pagamento combinado com o administrador e informe abaixo o valor em dólares. O saldo é liberado depois da confirmação.</p>
        <form id="reqf">
          <label class="field"><span>Valor (US$)</span><input class="input" type="number" name="amount" min="1" step="0.01" required placeholder="Ex.: 20" /></label>
          <label class="field"><span>Observação (como pagou, comprovante…)</span><input class="input" name="note" maxlength="200" /></label>
          <button class="btn primary block">Enviar pedido</button>
        </form>
      </div>
      <h3>Pedidos</h3><div class="panel list" id="reqs"><span class="muted">Carregando…</span></div>
      <h3>Extrato</h3><div class="panel list" id="txs"><span class="muted">Carregando…</span></div>`;
    $('#reqf').onsubmit = async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      try { await api('/credit-requests', f); toast('Pedido enviado ao administrador!'); renderWallet(c); } catch (err) { toast(err.message, true); }
    };
    try {
      const d = await api('/transactions');
      const label = { credit: 'Crédito liberado', debit: 'Débito do admin', buyin: 'Entrada na mesa', cashout: 'Saída da mesa', refund: 'Devolução' };
      $('#reqs').innerHTML = d.requests.length ? d.requests.map((r) => `
        <div class="item"><div class="grow"><b>${money(r.amount_cents)}</b><div class="small muted">${fmtDate(r.created_at)} ${r.note ? '· ' + esc(r.note) : ''}</div></div>
        <span class="badge ${r.status}">${{ pending: 'Pendente', approved: 'Aprovado', rejected: 'Recusado' }[r.status]}</span></div>`).join('') : '<span class="muted">Nenhum pedido ainda.</span>';
      $('#txs').innerHTML = d.transactions.length ? d.transactions.map((t) => `
        <div class="item"><div class="grow"><b>${label[t.type] || t.type}</b><div class="small muted">${fmtDate(t.created_at)} ${t.note ? '· ' + esc(t.note) : ''}</div></div>
        <b class="${t.amount_cents >= 0 ? 'green' : 'red'}">${t.amount_cents >= 0 ? '+' : '−'}${money(Math.abs(t.amount_cents))}</b></div>`).join('') : '<span class="muted">Sem movimentações.</span>';
    } catch (e) { toast(e.message, true); }
  }

  // ---------------- regras ----------------
  function renderRules(c) {
    const HANDS = [
      ['Royal Flush', 'Royal Flush', 'A, K, Q, J e 10 do mesmo naipe. A mão mais forte do jogo.', 'As Ks Qs Js Ts', [0, 1, 2, 3, 4]],
      ['Straight Flush', 'Straight Flush', 'Cinco cartas em sequência do mesmo naipe.', '9h 8h 7h 6h 5h', [0, 1, 2, 3, 4]],
      ['Quadra', 'Four of a Kind', 'Quatro cartas do mesmo valor.', 'Qc Qd Qh Qs 7d', [0, 1, 2, 3]],
      ['Full House', 'Full House', 'Uma trinca + um par.', 'Kh Kd Kc 4s 4h', [0, 1, 2, 3, 4]],
      ['Flush', 'Flush', 'Cinco cartas do mesmo naipe, fora de sequência.', 'Ad Jd 8d 6d 2d', [0, 1, 2, 3, 4]],
      ['Sequência', 'Straight', 'Cinco cartas em sequência, de naipes variados. O Ás pode ser alto (10-J-Q-K-A) ou baixo (A-2-3-4-5).', 'Tc 9d 8s 7h 6c', [0, 1, 2, 3, 4]],
      ['Trinca', 'Three of a Kind', 'Três cartas do mesmo valor.', '7s 7h 7d Kc 2s', [0, 1, 2]],
      ['Dois Pares', 'Two Pair', 'Dois pares diferentes.', 'Jh Js 5c 5d Ah', [0, 1, 2, 3]],
      ['Par', 'One Pair', 'Duas cartas do mesmo valor.', 'Ac Ad 9s 6h 3c', [0, 1]],
      ['Carta Alta', 'High Card', 'Nenhuma combinação: vale a carta mais alta.', 'Kd Js 8c 5h 2d', [0]],
    ];
    c.innerHTML = `
      <div class="rules">
        <h2 class="title">Regras e como jogar</h2>
        <div class="toc">
          <a href="#r-obj">Objetivo</a><a href="#r-mao">Uma mão</a><a href="#r-acoes">Jogadas</a>
          <a href="#r-rank">Ranking</a><a href="#r-ex">Exemplo</a><a href="#r-pos">Posições</a><a href="#r-app">No app</a>
        </div>

        <div class="panel" id="r-obj">
          <h3 style="margin-top:0">🎯 Objetivo</h3>
          <p>No <b>Texas Hold'em</b> cada jogador recebe <b>2 cartas fechadas</b> (só você vê) e a mesa abre até <b>5 cartas comunitárias</b> que todos podem usar.
          Você ganha o <b>pote</b> (todas as apostas da mão) de dois jeitos:</p>
          <ul>
            <li>Ter a <b>melhor mão de 5 cartas</b> no final (o <i>showdown</i>), combinando suas 2 cartas com as 5 da mesa; ou</li>
            <li>Fazer <b>todos os outros desistirem</b> antes disso.</li>
          </ul>
          <div class="demo-table">
            <div class="lbl">Suas cartas</div><div class="cards-row">${cards('Ah Kh')}</div>
            <div class="lbl">Mesa (comunitárias)</div><div class="cards-row">${cards('Qh Jh 2c 7d Th')}</div>
            <div class="lbl" style="color:var(--gold)">Sua melhor mão: Royal Flush ♥</div>
          </div>
        </div>

        <div class="panel" id="r-mao">
          <h3 style="margin-top:0">🃏 Como funciona uma mão</h3>
          <ol class="steps">
            <li><b>Blinds:</b> os dois jogadores à esquerda do botão (D) colocam apostas obrigatórias: o <b>Small Blind</b> (SB) e o <b>Big Blind</b> (BB, o dobro). Isso garante que sempre há algo em disputa.</li>
            <li><b>Pré-flop:</b> todos recebem 2 cartas. O jogador à esquerda do BB começa a apostar.
              <div class="demo-table"><div class="cards-row">${card(null)}${card(null)}</div></div></li>
            <li><b>Flop:</b> abrem-se 3 cartas na mesa. Nova rodada de apostas.
              <div class="demo-table"><div class="cards-row">${cards('9s 9d 4c')}${card('')}${card('')}</div></div></li>
            <li><b>Turn:</b> abre-se a 4ª carta. Nova rodada de apostas.
              <div class="demo-table"><div class="cards-row">${cards('9s 9d 4c Kh')}${card('')}</div></div></li>
            <li><b>River:</b> abre-se a 5ª e última carta. Última rodada de apostas.
              <div class="demo-table"><div class="cards-row">${cards('9s 9d 4c Kh 2s')}</div></div></li>
            <li><b>Showdown:</b> quem sobrou mostra as cartas. A melhor mão de 5 cartas leva o pote. Em empate, o pote é dividido.</li>
          </ol>
          <p class="muted small">Depois de cada mão o botão do dealer (D) passa para o próximo jogador à esquerda.</p>
        </div>

        <div class="panel" id="r-acoes">
          <h3 style="margin-top:0">🕹️ As jogadas</h3>
          <dl class="glossary">
            <dt>Fold (Desistir)</dt><dd>Joga suas cartas fora e sai da mão. Você perde o que já apostou nela.</dd>
            <dt>Check (Passar)</dt><dd>Passa a vez sem apostar. Só é possível quando ninguém apostou na rodada.</dd>
            <dt>Call (Pagar)</dt><dd>Iguala a maior aposta da rodada para continuar na mão.</dd>
            <dt>Bet (Apostar)</dt><dd>Primeira aposta de uma rodada. A mínima é o valor do Big Blind.</dd>
            <dt>Raise (Aumentar)</dt><dd>Aumenta a aposta atual. O aumento precisa ser pelo menos do tamanho do último aumento. Os outros precisam pagar, aumentar de novo ou desistir.</dd>
            <dt>All-in</dt><dd>Aposta todas as suas fichas. Se alguém apostar mais do que você tem, cria-se um <b>pote paralelo (side pot)</b> que você não disputa — você só pode ganhar até o valor que colocou de cada adversário.</dd>
          </dl>
          <p class="muted small">No-Limit: você pode apostar qualquer valor até o total das suas fichas a qualquer momento.</p>
        </div>

        <div class="panel" id="r-rank">
          <h3 style="margin-top:0">🏆 Ranking das mãos (da maior para a menor)</h3>
          ${HANDS.map((h, i) => `
            <div class="hand-rank">
              <div class="num">${i + 1}</div>
              <div class="grow">
                <h4>${h[0]} <span class="en">· ${h[1]}</span></h4>
                <div class="small muted">${h[2]}</div>
                <div class="demo">${cards(h[3], h[4])}</div>
              </div>
            </div>`).join('')}
          <p class="muted small">As cartas destacadas formam a combinação; as outras são o "kicker" (desempate). Valores do maior ao menor: A, K, Q, J, 10, 9, 8, 7, 6, 5, 4, 3, 2. Os naipes (♠ ♥ ♦ ♣) não têm valor entre si.</p>
        </div>

        <div class="panel" id="r-ex">
          <h3 style="margin-top:0">🔎 Exemplo de showdown</h3>
          <div class="demo-table">
            <div class="lbl">Mesa</div><div class="cards-row">${cards('Ks 8d 8c 3h Js')}</div>
            <div class="lbl">Ana</div><div class="cards-row">${cards('Kd Qc')} <span style="margin-left:8px;align-self:center">Dois Pares: Reis e Oitos</span></div>
            <div class="lbl">Bruno</div><div class="cards-row">${cards('8h 2s')} <span style="margin-left:8px;align-self:center;color:var(--gold)">Trinca de Oitos 🏆</span></div>
          </div>
          <p>Bruno vence: <b>trinca</b> é maior que <b>dois pares</b>. Se os dois tivessem a mesma mão, o desempate seria pelas cartas restantes (kicker).</p>
        </div>

        <div class="panel" id="r-pos">
          <h3 style="margin-top:0">📍 Posições</h3>
          <dl class="glossary">
            <dt>D · Dealer / Botão</dt><dd>Melhor posição: age por último nas rodadas depois do flop, vendo o que os outros fizeram.</dd>
            <dt>SB · Small Blind</dt><dd>À esquerda do botão. Aposta obrigatória de metade do big blind.</dd>
            <dt>BB · Big Blind</dt><dd>À esquerda do SB. Aposta obrigatória cheia. É o último a agir no pré-flop.</dd>
          </dl>
          <p class="muted small">Dica: jogue mais mãos perto do botão e seja seletivo nas primeiras posições.</p>
        </div>

        <div class="panel" id="r-app">
          <h3 style="margin-top:0">📱 Como jogar no app</h3>
          <ol class="steps">
            <li><b>Créditos:</b> na aba <b>Carteira</b>, peça créditos em dólar. O administrador libera depois do pagamento. 1 crédito = US$ 1,00.</li>
            <li><b>Sentar:</b> abra uma mesa, toque em <b>Sentar</b> num lugar vazio e escolha quanto levar (entrada). Esse valor sai do seu saldo e vira fichas.</li>
            <li><b>Jogar:</b> quando for sua vez a placa acende em dourado e aparecem os botões <b>Fold</b>, <b>Check/Call</b> e <b>Aumentar</b>. Você tem 25 segundos. Se acabar, entra o <b>tempo extra</b> de mais 10 segundos, com alerta sonoro e vibração. Se o tempo extra também acabar, o app passa (check) ou desiste (fold) por você.</li>
            <li><b>Mesas e bots 🤖:</b> há 3 mesas de 6 lugares e 3 de 12. Toda mesa começa cheia de bots, cada um com seu estilo (agressivo, conservador, etc.). Quando um jogador real entra, um bot sai para dar o lugar (se a mão estiver em andamento, você espera na fila até o fim dela). Quem perde todas as fichas sai e o lugar fica vazio: ninguém entra no lugar, e a mesa vai esvaziando até sobrar o vencedor.</li>
            <li><b>Sair:</b> toque em <b>Levantar</b>. Suas fichas voltam para o saldo ao fim da mão em andamento.</li>
          </ol>
        </div>
      </div>`;
    c.querySelectorAll('.toc a').forEach((a) => (a.onclick = (e) => { e.preventDefault(); $(a.getAttribute('href')).scrollIntoView({ behavior: 'smooth', block: 'start' }); }));
  }

  // ---------------- admin ----------------
  async function renderAdmin(c) {
    c.innerHTML = `<h2 class="title">Administração</h2><div id="ov" class="stats"></div>
      <h3>Pedidos de crédito</h3><div class="panel list" id="areqs"><span class="muted">Carregando…</span></div>
      <h3>Jogadores</h3><div class="panel" id="ausers"><span class="muted">Carregando…</span></div>`;
    try {
      const [ov, reqs, users] = await Promise.all([api('/admin/overview'), api('/admin/requests'), api('/admin/users')]);
      $('#ov').innerHTML = `
        <div class="stat"><span>Cadastros pendentes</span><b class="${ov.pendingUsers ? 'gold' : ''}">${ov.pendingUsers}</b></div>
        <div class="stat"><span>Pedidos de crédito</span><b class="${ov.pendingRequests ? 'gold' : ''}">${ov.pendingRequests}</b></div>
        <div class="stat"><span>Saldos dos jogadores</span><b>${money(ov.balances)}</b></div>
        <div class="stat"><span>Fichas nas mesas</span><b>${money(ov.chipsOnTables)}</b></div>
        <div class="stat"><span>Resultado dos bots (casa)</span><b class="${ov.houseNet >= 0 ? 'green' : 'red'}">${ov.houseNet >= 0 ? '+' : '−'}${money(Math.abs(ov.houseNet))}</b></div>
        <div class="stat"><span>Mãos jogadas</span><b>${ov.hands}</b></div>`;
      $('#areqs').innerHTML = reqs.length ? reqs.map((r) => `
        <div class="item"><div class="grow"><b>${esc(r.name)}</b> pediu <b class="gold">${money(r.amount_cents)}</b>
          <div class="small muted">${esc(r.email)} · ${fmtDate(r.created_at)} ${r.note ? '· ' + esc(r.note) : ''}</div></div>
          ${r.status === 'pending' ? `<button class="btn green sm" data-req="${r.id}" data-d="approve">Liberar</button><button class="btn red sm" data-req="${r.id}" data-d="reject">✕</button>` : `<span class="badge ${r.status}">${r.status === 'approved' ? 'Liberado' : 'Recusado'}</span>`}
        </div>`).join('') : '<span class="muted">Nenhum pedido.</span>';
      const st = { pending: 'Pendente', approved: 'Aprovado', blocked: 'Bloqueado' };
      $('#ausers').innerHTML = users.map((u) => `
        <div class="user-row">
          <div class="row"><div class="grow"><b>${esc(u.name)}</b> ${u.is_admin ? '<span class="badge approved">admin</span>' : ''}
            <div class="small muted">${esc(u.email)}</div></div>
            <div style="text-align:right"><b class="gold">${money(u.balance_cents)}</b>${u.table_id ? `<div class="small muted">+${money(u.chips_cents)} na mesa</div>` : ''}</div></div>
          <div class="acts">
            <span class="badge ${u.status}">${st[u.status]}</span>
            ${u.id !== S.user.id && u.status !== 'approved' ? `<button class="btn green sm" data-st="approved" data-u="${u.id}">Aprovar</button>` : ''}
            ${u.id !== S.user.id && u.status !== 'blocked' ? `<button class="btn red sm" data-st="blocked" data-u="${u.id}">Bloquear</button>` : ''}
            ${u.status === 'approved' ? `<input class="input" type="number" step="0.01" placeholder="US$" id="amt${u.id}" />
              <button class="btn primary sm" data-cr="${u.id}">+ Crédito</button><button class="btn sm" data-db="${u.id}">− Débito</button>` : ''}
          </div>
        </div>`).join('');
    } catch (e) { return toast(e.message, true); }

    c.querySelectorAll('[data-req]').forEach((b) => (b.onclick = async () => {
      b.disabled = true;
      try { await api(`/admin/requests/${b.dataset.req}/${b.dataset.d}`, {}); toast(b.dataset.d === 'approve' ? 'Créditos liberados!' : 'Pedido recusado.'); renderAdmin(c); refreshMe(); } catch (e) { toast(e.message, true); b.disabled = false; }
    }));
    c.querySelectorAll('[data-st]').forEach((b) => (b.onclick = async () => {
      try { await api(`/admin/users/${b.dataset.u}/status`, { status: b.dataset.st }); toast('Status atualizado.'); renderAdmin(c); } catch (e) { toast(e.message, true); }
    }));
    const adj = (sign) => async (e) => {
      const id = e.target.dataset.cr || e.target.dataset.db;
      const v = Number($('#amt' + id).value);
      if (!v || v <= 0) return toast('Informe um valor em US$.', true);
      const note = sign > 0 ? 'Créditos liberados pelo admin' : 'Débito pelo admin';
      if (!confirm(`${sign > 0 ? 'Creditar' : 'Debitar'} ${money(v * 100)}?`)) return;
      try { await api(`/admin/users/${id}/credit`, { amount: sign * v, note }); toast('Saldo atualizado.'); renderAdmin(c); refreshMe(); } catch (err) { toast(err.message, true); }
    };
    c.querySelectorAll('[data-cr]').forEach((b) => (b.onclick = adj(1)));
    c.querySelectorAll('[data-db]').forEach((b) => (b.onclick = adj(-1)));
  }

  async function refreshMe() {
    try { const me = await api('/me'); S.user = me.user; updateBalance(); } catch {}
  }

  // ---------------- mesa ----------------
  function openTable(id) {
    S.table = id;
    S.ts = null;
    S.actionKey = '';
    app.innerHTML = `
      <div class="tableview">
        <div class="tv-top">
          <button class="btn sm" id="tback">‹ Lobby</button>
          <div class="info"><b id="tname">Mesa</b><span id="tinfo"></span></div>
          <button class="btn sm red hidden" id="tleave">Levantar</button>
        </div>
        <div class="tv-area" id="tarea"><div class="felt"></div></div>
        <div class="myhand" id="myhand"></div>
        <div class="extrabanner hidden" id="extrabanner">⏰ TEMPO EXTRA — jogue agora!</div>
        <div class="actions" id="tact"></div>
      </div>`;
    $('#tback').onclick = () => { S.socket?.emit('unwatch'); renderShell(); };
    $('#tleave').onclick = () => {
      if (!confirm('Levantar da mesa? Suas fichas voltam para o saldo ao fim da mão.')) return;
      S.socket.emit('leave', S.table);
    };
    S.socket?.emit('watch', id);
  }

  // posição visual: meu lugar sempre embaixo
  const posOf = (seat, mySeat, n) => (seat - (mySeat ?? 0) + n) % n;
  // coordenadas (%) do lugar visual p numa elipse; p=0 embaixo, sentido horário
  function seatXY(p, n, k = 1) {
    const a = Math.PI / 2 + (p * 2 * Math.PI) / n;
    return { x: 50 + 39 * k * Math.cos(a), y: 48 + 40 * k * Math.sin(a) };
  }
  const at = (o) => `left:${o.x.toFixed(2)}%;top:${o.y.toFixed(2)}%`;

  function renderTable() {
    const st = S.ts;
    if (!st || !$('#tarea')) return;
    const n = st.seats.length;
    const mySeat = st.me ? st.me.seat : null;
    $('#tname').textContent = st.name;
    $('#tinfo').textContent = `Blinds ${money(st.sb)}/${money(st.bb)} · ${st.phase === 'waiting' ? 'aguardando jogadores' : 'Mão #' + st.handNo}`;
    $('#tleave').classList.toggle('hidden', !st.me && !st.queuedMe);
    $('#tleave').textContent = st.queuedMe ? 'Sair da fila' : 'Levantar';
    $('#tarea').classList.toggle('big', n > 6);

    const winners = new Set((st.lastResult?.winners || []).map((w) => w.seat));
    const winCards = new Set(st.phase === 'showdown' && st.lastResult && !st.lastResult.byFold ? st.lastResult.winners.flatMap((w) => w.cards || []) : []);
    const shownHands = Object.fromEntries((st.lastResult?.shown || []).map((s) => [s.seat, s.hand]));

    let html = '<div class="felt"></div>';
    html += `<div class="pot"><span class="chipico"></span>Pote ${money(st.pot)}</div>`;
    html += `<div class="board">${[0, 1, 2, 3, 4].map((i) => card(st.board[i] || '', st.board[i] ? (winCards.size ? (winCards.has(st.board[i]) ? 'hl' : 'dim') : (i >= (S.boardShown || 0) ? 'deal' : '')) : '')).join('')}</div>`;
    S.boardShown = st.board.length;
    html += `<div class="phase">${st.phase === 'waiting' ? '' : st.phaseLabel}</div>`;
    if (st.phase === 'showdown' && st.lastResult) {
      const w = st.lastResult.winners;
      html += `<div class="result">🏆 ${w.map((x) => `${esc(x.name)} ganhou ${money(x.amount)}`).join(' · ')}${w[0]?.hand ? `<small>${esc(w[0].hand)}</small>` : ''}</div>`;
    } else if (st.phase === 'waiting') {
      html += `<div class="result" style="border-color:var(--line);color:var(--muted)">${st.me ? (st.seats.filter(Boolean).length < 2 ? 'Você venceu todos! Sem adversários na mesa.' : 'Começando a próxima mão…') : 'Toque em “Sentar na mesa”'}</div>`;
    }

    st.seats.forEach((s, i) => {
      const p = posOf(i, mySeat, n);
      const xy = seatXY(p, n);
      if (s && s.bet > 0) html += `<div class="betchip" style="${at(seatXY(p, n, 0.6))}">${money(s.bet)}</div>`;
      if (!s) {
        html += `<div class="seat empty" style="${at(xy)}"><div class="cards"></div><div class="plate">${!st.me ? `<button data-sit="${i}">Sentar</button>` : '<span class="small">vazio</span>'}</div></div>`;
        return;
      }
      const isMe = i === mySeat;
      const turn = st.toAct === i;
      const cls = ['seat', isMe && 'me', turn && 'turn', s.folded && 'folded', (s.sittingOut || s.leaving) && 'out', st.phase === 'showdown' && winners.has(i) && 'winner'].filter(Boolean).join(' ');
      const cardHtml = s.cards.map((c) => card(c, winCards.size && c ? (winCards.has(c) ? 'hl' : 'dim') : '')).join('');
      const act = s.sittingOut ? 'Ausente' : s.leaving ? 'Saindo…' : s.lastAction;
      html += `<div class="${cls}" style="${at(xy)}">
        <div class="cards">${cardHtml}</div>
        ${st.dealer === i && st.phase !== 'waiting' ? '<div class="dealer">D</div>' : ''}
        ${st.phase === 'preflop' && st.sbIdx === i ? '<div class="blind">SB</div>' : ''}${st.phase === 'preflop' && st.bbIdx === i ? '<div class="blind">BB</div>' : ''}
        <div class="plate">
          <div class="nm">${esc(s.name)}${isMe ? ' (você)' : ''}</div>
          <div class="ch">${s.allIn ? 'ALL-IN' : money(s.chips)}</div>
          <div class="act">${shownHands[i] && st.phase === 'showdown' ? `<span class="handname">${esc(shownHands[i])}</span>` : esc(act || (s.isBot ? s.style : ''))}</div>
          ${turn ? `<div class="tbar ${st.inExtra ? 'extra' : ''}" id="tbar"></div>` : ''}
        </div>
        ${turn && st.inExtra ? '<div class="extratag">⏰ tempo extra <b id="extracount"></b></div>' : ''}
      </div>`;
    });
    html += `<div class="feed">${st.feed.slice(-3).map(esc).join('<br/>')}</div>`;
    $('#tarea').innerHTML = html;
    $('#tarea').querySelectorAll('[data-sit]').forEach((b) => (b.onclick = () => openBuyin(st)));
    $('#myhand').textContent = st.me?.hand && st.phase !== 'waiting' ? 'Sua mão: ' + st.me.hand : '';
    renderActions();
  }

  function renderActions() {
    const st = S.ts;
    const box = $('#tact');
    if (!box) return;
    const me = st.me;
    if (!me) {
      if (st.queuedMe) {
        box.innerHTML = `<div class="waitbar">⏳ Você está na fila. Um bot sai no fim desta mão e você entra no lugar dele.</div>`;
      } else if (S.seated && S.seated.tableId !== st.id) {
        box.innerHTML = `<div class="waitbar">Você está assistindo. Você já está em outra mesa.</div>`;
      } else {
        const full = st.seats.every(Boolean);
        box.innerHTML = `<button class="btn primary block" id="sitbtn">Sentar na mesa</button>
          <div class="waitbar small">${full && st.phase !== 'waiting' ? 'A mesa está cheia de bots: você entra no fim da mão, no lugar de um deles.' : 'Escolha quanto levar e entre no jogo.'}</div>`;
        $('#sitbtn').onclick = () => openBuyin(st);
      }
      S.actionKey = '';
      return;
    }
    if (me.sittingOut) {
      box.innerHTML = `<div class="waitbar">Você está ausente (tempo esgotado).</div><button class="btn primary block" id="sitback">Voltar a jogar</button>`;
      $('#sitback').onclick = () => S.socket.emit('sitback', S.table);
      S.actionKey = '';
      return;
    }
    const exb = $('#extrabanner');
    if (exb) exb.classList.toggle('hidden', !(me.myTurn && st.inExtra));
    if (!me.myTurn) {
      const msg = st.phase === 'waiting' || st.phase === 'showdown' ? 'Aguardando a próxima mão…' : 'Aguarde sua vez…';
      const key = 'wait:' + msg;
      if (S.actionKey !== key) {
        box.innerHTML = `<div class="waitbar">${msg}</div>`;
        S.actionKey = key;
      }
      return;
    }
    const key = `${st.handNo}-${st.phase}-${st.currentBet}-${me.toCall}`;
    if (S.actionKey === key) return; // preserva o slider
    S.actionKey = key;
    const min = me.minRaiseTo;
    const max = me.maxRaiseTo;
    S.raiseTo = Math.min(max, min);
    const potRaise = (frac) => {
      const target = st.currentBet + Math.round((st.pot + me.toCall) * frac);
      return Math.max(min, Math.min(max, target));
    };
    const verb = st.currentBet === 0 ? 'Apostar' : 'Aumentar';
    box.innerHTML = `
      ${me.canRaise ? `<div class="raisebox hidden" id="rbox">
        <div class="presets">
          <button data-p="min">Mín</button><button data-p="0.5">½ Pote</button><button data-p="0.75">¾ Pote</button><button data-p="1">Pote</button><button data-p="max">All-in</button>
        </div>
        <div class="row"><input type="range" id="rr" min="${min}" max="${max}" step="${Math.max(1, Math.round(st.bb / 2))}" value="${S.raiseTo}" class="grow" /><span class="amt" id="ramt">${money(S.raiseTo)}</span></div>
      </div>` : ''}
      <div class="main">
        <button class="btn red" data-a="fold">Fold</button>
        ${me.canCheck ? `<button class="btn blue" data-a="check">Check</button>` : `<button class="btn blue" data-a="call">Call ${money(me.toCall)}</button>`}
        ${me.canRaise ? `<button class="btn primary" id="rbtn">${verb}</button>` : ''}
      </div>`;
    const send = (type, amount) => {
      S.socket.emit('action', { tableId: S.table, type, amount }, (r) => r?.error && toast(r.error, true));
    };
    box.querySelectorAll('[data-a]').forEach((b) => (b.onclick = () => send(b.dataset.a)));
    const rbtn = $('#rbtn');
    if (rbtn) {
      const rbox = $('#rbox');
      const rr = $('#rr');
      const setV = (v) => { S.raiseTo = Math.round(v); rr.value = S.raiseTo; $('#ramt').textContent = S.raiseTo >= max ? 'All-in ' + money(max) : money(S.raiseTo); rbtn.textContent = `${verb} ${money(S.raiseTo)}`; };
      rr.oninput = () => setV(Number(rr.value));
      rbox.querySelectorAll('[data-p]').forEach((b) => (b.onclick = () => setV(b.dataset.p === 'min' ? min : b.dataset.p === 'max' ? max : potRaise(Number(b.dataset.p)))));
      rbtn.onclick = () => {
        if (rbox.classList.contains('hidden')) { rbox.classList.remove('hidden'); setV(S.raiseTo); return; }
        if (S.raiseTo >= max) send('allin'); else send('raise', S.raiseTo);
      };
    }
  }

  function openBuyin(st) {
    const bal = S.user.balance;
    const max = Math.min(st.maxBuyin, bal);
    const m = $('#modal');
    if (bal < st.minBuyin) {
      m.innerHTML = `<div class="sheet"><h3>Saldo insuficiente</h3><p class="muted">A entrada mínima desta mesa é ${money(st.minBuyin)} e seu saldo é ${money(bal)}.</p>
        <button class="btn primary block" id="goWallet">Pedir créditos</button><button class="btn ghost block" id="mclose">Fechar</button></div>`;
      m.classList.remove('hidden');
      $('#mclose').onclick = () => m.classList.add('hidden');
      $('#goWallet').onclick = () => { m.classList.add('hidden'); S.tab = 'carteira'; S.socket?.emit('unwatch'); renderShell(); };
      return;
    }
    const def = Math.min(max, Math.max(st.minBuyin, Math.round(st.maxBuyin / 2)));
    m.innerHTML = `<div class="sheet">
      <h3>Sentar na ${esc(st.name)}</h3>
      <p class="muted small">Escolha quanto levar para a mesa. Seu saldo: ${money(bal)}</p>
      <div class="center" style="font-size:32px;font-weight:800;color:var(--gold);margin:8px 0" id="bv">${money(def)}</div>
      <input type="range" id="br" min="${st.minBuyin}" max="${max}" step="${st.bb}" value="${def}" style="width:100%;accent-color:var(--gold)" />
      <div class="row small muted" style="justify-content:space-between;margin-bottom:16px"><span>${money(st.minBuyin)}</span><span>${money(max)}</span></div>
      <button class="btn primary block" id="bok">Sentar</button>
      <button class="btn ghost block" id="mclose">Cancelar</button></div>`;
    m.classList.remove('hidden');
    const br = $('#br');
    br.oninput = () => ($('#bv').textContent = money(br.value));
    $('#mclose').onclick = () => m.classList.add('hidden');
    m.onclick = (e) => { if (e.target === m) m.classList.add('hidden'); };
    $('#bok').onclick = () => {
      $('#bok').disabled = true;
      S.socket.emit('sit', { tableId: st.id, buyin: Number(br.value) }, (r) => {
        m.classList.add('hidden');
        if (r?.error) toast(r.error, true);
        else if (r?.queued) toast('Você está na fila: entra no fim desta mão. 🍀');
        else { toast('Boa sorte! 🍀'); beep(660); }
      });
    };
  }

  // barra de tempo da vez
  function tick() {
    const st = S.ts;
    const bar = document.getElementById('tbar');
    if (st && bar && st.toAct >= 0) {
      const left = st.deadline - (Date.now() + S.clockSkew);
      const total = st.inExtra ? st.extraMs : st.turnMs;
      const pct = Math.max(0, Math.min(100, (left / total) * 100));
      bar.style.width = pct + '%';
      bar.classList.toggle('low', !st.inExtra && pct < 25);
      const ex = document.getElementById('extracount');
      if (ex) ex.textContent = Math.max(0, Math.ceil(left / 1000)) + 's';
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);

  boot();
})();
