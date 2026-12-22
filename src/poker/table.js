import { EventEmitter } from 'events';
import { shuffledDeck } from './cards.js';
import { bestHand, compareScores } from './evaluator.js';
import { decideBot, makeBot } from './bot.js';

const PHASE_LABEL = { waiting: 'Aguardando', preflop: 'Pré-flop', flop: 'Flop', turn: 'Turn', river: 'River', showdown: 'Showdown' };

/**
 * Mesa de Texas Hold'em No-Limit. Todos os valores em centavos de dólar.
 * Eventos:
 *  - 'update'               estado mudou (re-transmitir)
 *  - 'cashout' {userId, chips}    jogador saiu: devolver fichas ao saldo
 *  - 'handEnd' {stacks:[{userId,chips}], houseDelta}
 *  - 'log' texto
 */
export class Table extends EventEmitter {
  constructor(cfg) {
    super();
    this.id = cfg.id;
    this.name = cfg.name;
    this.sb = cfg.sb;
    this.bb = cfg.bb;
    this.minBuyin = cfg.minBuyin;
    this.maxBuyin = cfg.maxBuyin;
    this.maxSeats = cfg.maxSeats ?? 6;
    this.botTarget = cfg.botTarget ?? this.maxSeats; // bots completam a mesa inteira
    this.turnMs = cfg.turnMs ?? 25000;
    this.extraMs = cfg.extraMs ?? 10000; // tempo extra depois que o tempo normal acaba
    this.inExtra = false;
    this.queue = []; // humanos esperando um bot sair: {userId, name, chips}
    this.fast = !!cfg.fast; // testes: sem atrasos
    this.requireHuman = cfg.requireHuman ?? true;

    this.seats = Array(this.maxSeats).fill(null);
    this.phase = 'waiting';
    this.board = [];
    this.deck = [];
    this.dealer = -1;
    this.sbIdx = -1;
    this.bbIdx = -1;
    this.handNo = 0;
    this.toAct = -1;
    this.currentBet = 0;
    this.minRaise = this.bb;
    this.deadline = 0;
    this.timer = null;
    this.pending = null; // timeout agendado (próxima mão / próxima rua)
    this.lastResult = null;
    this.runout = false;
    this.botStartChips = 0;
    this.feed = []; // histórico curto de ações
    this.manageBots(); // a mesa começa cheia de bots
  }

  // ---------- utilidades ----------
  delay(ms) { return this.fast ? 0 : ms; }
  occupied() { return this.seats.map((s, i) => (s ? i : -1)).filter((i) => i >= 0); }
  humans() { return this.seats.filter((s) => s && !s.isBot); }
  bots() { return this.seats.filter((s) => s && s.isBot); }
  seatOf(userId) { return this.seats.findIndex((s) => s && !s.isBot && s.userId === userId); }
  inHandIdx() { return this.occupied().filter((i) => this.seats[i].inHand); }
  liveIdx() { return this.inHandIdx().filter((i) => !this.seats[i].folded); }
  canActIdx() { return this.liveIdx().filter((i) => !this.seats[i].allIn); }
  pot() { return this.seats.reduce((a, s) => a + (s ? s.total : 0), 0); }
  handRunning() { return ['preflop', 'flop', 'turn', 'river'].includes(this.phase); }

  next(from, pred) {
    for (let k = 1; k <= this.maxSeats; k++) {
      const i = (from + k + this.maxSeats) % this.maxSeats;
      if (this.seats[i] && pred(this.seats[i], i)) return i;
    }
    return -1;
  }

  push(msg) {
    this.feed.push(msg);
    if (this.feed.length > 30) this.feed.shift();
  }

  changed() { this.emit('update'); }

  newSeat(props) {
    return {
      userId: null, name: '', isBot: false, chips: 0, hole: [], bet: 0, total: 0,
      folded: false, allIn: false, acted: false, inHand: false, sittingOut: false,
      leaving: false, lastAction: '', timeouts: 0, profile: null, showCards: false,
      ...props,
    };
  }

  // ---------- jogadores ----------
  sit(userId, name, chips) {
    if (this.seatOf(userId) >= 0 || this.queue.some((q) => q.userId === userId)) return { error: 'Você já está nesta mesa.' };
    let idx = this.seats.findIndex((s) => !s);
    if (idx < 0 && this.phase === 'waiting' && !this.pending) {
      // entre mãos: troca um bot pelo humano na hora
      idx = this.seats.findIndex((s) => s && s.isBot);
      if (idx >= 0) { this.push(`${this.seats[idx].name} saiu da mesa`); this.seats[idx] = null; }
    }
    if (idx < 0) {
      if (!this.seats.some((s) => s && s.isBot)) return { error: 'Mesa cheia (só jogadores reais). Tente outra mesa.' };
      // mão em andamento: entra na fila; um bot sai no fim da mão
      this.queue.push({ userId, name, chips });
      this.push(`${name} vai entrar no fim da mão`);
      this.changed();
      return { queued: true };
    }
    this.seats[idx] = this.newSeat({ userId, name, chips });
    this.push(`${name} sentou com $${(chips / 100).toFixed(2)}`);
    if (!this.handRunning()) this.manageBots();
    this.changed();
    this.maybeStart();
    return { seat: idx };
  }

  leave(userId) {
    const qi = this.queue.findIndex((q) => q.userId === userId);
    if (qi >= 0) {
      const [q] = this.queue.splice(qi, 1);
      this.emit('cashout', { userId: q.userId, chips: q.chips });
      this.changed();
      return;
    }
    const i = this.seatOf(userId);
    if (i < 0) return;
    const s = this.seats[i];
    if (this.handRunning() && s.inHand && !s.folded) {
      s.leaving = true;
      if (this.toAct === i) this.applyAction(i, { type: 'fold' });
      else {
        s.folded = true;
        s.lastAction = 'Fold';
        this.push(`${s.name} saiu (fold)`);
        this.afterAction(null);
      }
      return;
    }
    if (this.handRunning() && s.inHand) { s.leaving = true; this.changed(); return; }
    this.removeHuman(i);
    if (!this.handRunning()) this.manageBots();
    this.changed();
  }

  removeHuman(i) {
    const s = this.seats[i];
    this.seats[i] = null;
    this.push(`${s.name} saiu da mesa`);
    this.emit('cashout', { userId: s.userId, chips: s.chips });
  }

  sitBack(userId) {
    const i = this.seatOf(userId);
    if (i < 0) return;
    this.seats[i].sittingOut = false;
    this.seats[i].timeouts = 0;
    this.changed();
    this.maybeStart();
  }

  /** Coloca na mesa quem está na fila, tirando bots. Só entre mãos. */
  seatQueue() {
    while (this.queue.length) {
      let idx = this.seats.findIndex((s) => !s);
      if (idx < 0) {
        idx = this.seats.findIndex((s) => s && s.isBot);
        if (idx < 0) break;
        this.push(`${this.seats[idx].name} saiu para dar lugar`);
        this.seats[idx] = null;
      }
      const q = this.queue.shift();
      this.seats[idx] = this.newSeat({ userId: q.userId, name: q.name, chips: q.chips });
      this.push(`${q.name} sentou com ${(q.chips / 100).toFixed(2)}`);
    }
  }

  /** Mantém a mesa completa com bots enquanto houver humanos. Só entre mãos. */
  manageBots() {
    this.seatQueue();
    const humans = this.humans().length;
    // quem perdeu tudo sai e o lugar fica vazio (nenhum bot novo entra no lugar)
    this.seats.forEach((s, i) => {
      if (s && s.isBot && s.chips < this.bb) { this.push(`${s.name} perdeu tudo e saiu`); this.seats[i] = null; }
    });
    let total = this.occupied().length;
    // com jogadores reais na mesa, os bots que saíram não são repostos
    if (humans > 0) return;
    // sem jogadores reais: a mesa volta a ficar cheia para o próximo que entrar
    while (total > this.botTarget) {
      const bi = this.seats.findIndex((s) => s && s.isBot);
      if (bi < 0) break;
      this.push(`${this.seats[bi].name} saiu da mesa`);
      this.seats[bi] = null;
      total--;
    }
    const used = new Set(this.seats.filter(Boolean).map((s) => s.name));
    while (total < this.botTarget) {
      const idx = this.seats.findIndex((s) => !s);
      if (idx < 0) break;
      const b = makeBot(used);
      used.add(b.name);
      // stack do bot: entre 60% e 100% do buy-in máximo, arredondado ao big blind
      const chips = Math.round((this.maxBuyin * (0.6 + Math.random() * 0.4)) / this.bb) * this.bb;
      this.seats[idx] = this.newSeat({ name: b.name, isBot: true, chips, profile: b.profile });
      this.push(`${b.name} sentou (${b.profile.style})`);
      total++;
    }
  }

  maybeStart() {
    if (this.handRunning() || this.pending) return;
    const eligible = this.occupied().filter((i) => this.eligible(this.seats[i]));
    const activeHumans = this.humans().filter((s) => !s.sittingOut && !s.leaving && s.chips > 0).length;
    if (eligible.length < 2 || (this.requireHuman && activeHumans === 0)) {
      this.phase = 'waiting';
      this.changed();
      return;
    }
    this.pending = setTimeout(() => { this.pending = null; this.startHand(); }, this.delay(1500));
  }

  eligible(s) { return s && s.chips > 0 && !s.sittingOut && !s.leaving; }

  // ---------- mão ----------
  startHand() {
    if (this.handRunning()) return;
    this.manageBots();
    for (const s of this.seats) {
      if (!s) continue;
      Object.assign(s, { hole: [], bet: 0, total: 0, folded: false, allIn: false, acted: false, lastAction: '', showCards: false });
      s.inHand = this.eligible(s);
    }
    const players = this.inHandIdx();
    const activeHumans = this.humans().filter((s) => s.inHand).length;
    if (players.length < 2 || (this.requireHuman && activeHumans === 0)) {
      this.seats.forEach((s) => s && (s.inHand = false));
      this.phase = 'waiting';
      this.changed();
      return;
    }
    this.handNo++;
    this.deck = shuffledDeck();
    this.board = [];
    this.lastResult = null;
    this.runout = false;
    this.botStartChips = this.bots().filter((s) => s.inHand).reduce((a, s) => a + s.chips, 0);

    this.dealer = this.next(this.dealer < 0 ? -1 : this.dealer, (s) => s.inHand);
    if (players.length === 2) {
      this.sbIdx = this.dealer;
      this.bbIdx = this.next(this.dealer, (s) => s.inHand);
    } else {
      this.sbIdx = this.next(this.dealer, (s) => s.inHand);
      this.bbIdx = this.next(this.sbIdx, (s) => s.inHand);
    }
    this.push(`— Mão #${this.handNo} —`);
    this.post(this.sbIdx, this.sb, 'SB');
    this.post(this.bbIdx, this.bb, 'BB');
    for (let r = 0; r < 2; r++) for (const i of players) this.seats[i].hole.push(this.deck.pop());

    this.phase = 'preflop';
    this.currentBet = Math.max(...players.map((i) => this.seats[i].bet));
    this.minRaise = this.bb;
    const first = this.next(this.bbIdx, (s) => s.inHand && !s.folded && !s.allIn);
    if (first < 0 || this.roundComplete()) return this.endStreet();
    this.setTurn(first);
  }

  post(i, amount, label) {
    const s = this.seats[i];
    const a = Math.min(amount, s.chips);
    s.chips -= a;
    s.bet += a;
    s.total += a;
    if (s.chips === 0) s.allIn = true;
    s.lastAction = label;
  }

  roundComplete() {
    const can = this.canActIdx();
    if (can.length === 0) return true;
    const maxBet = Math.max(0, ...this.liveIdx().map((i) => this.seats[i].bet));
    // único jogador que ainda pode agir (os outros estão all-in): só age se precisar cobrir
    if (can.length === 1) return this.seats[can[0]].bet >= maxBet;
    return can.every((i) => this.seats[i].acted && this.seats[i].bet === this.currentBet);
  }

  setTurn(i) {
    clearTimeout(this.timer);
    this.toAct = i;
    const s = this.seats[i];
    this.deadline = Date.now() + this.turnMs;
    this.inExtra = false;
    this.changed();
    if (s.isBot) {
      const think = this.delay(700 + Math.random() * 1600);
      this.timer = setTimeout(() => this.botAct(i), think);
    } else {
      this.timer = setTimeout(() => this.startExtra(i), this.fast ? 0 : this.turnMs);
    }
  }

  /** Tempo normal acabou: mais 10 s de tempo extra, com alerta para o jogador. */
  startExtra(i) {
    if (this.toAct !== i || !this.handRunning()) return;
    this.inExtra = true;
    this.deadline = Date.now() + this.extraMs;
    this.push(`⏰ ${this.seats[i].name} está no tempo extra`);
    this.changed();
    this.timer = setTimeout(() => this.timeout(i), this.fast ? 0 : this.extraMs);
  }

  timeout(i) {
    if (this.toAct !== i || !this.handRunning()) return;
    const s = this.seats[i];
    s.timeouts++;
    if (s.timeouts >= 2) s.sittingOut = true;
    const toCall = this.currentBet - s.bet;
    this.applyAction(i, toCall > 0 ? { type: 'fold' } : { type: 'check' }, true);
  }

  botAct(i) {
    if (this.toAct !== i || !this.handRunning()) return;
    const s = this.seats[i];
    let d;
    try {
      d = decideBot({
        hole: s.hole, board: this.board, nOpp: this.liveIdx().length - 1,
        toCall: Math.min(this.currentBet - s.bet, s.chips), pot: this.pot(), chips: s.chips, bet: s.bet,
        currentBet: this.currentBet, minRaiseTo: this.minRaiseTo(i), bb: this.bb, phase: this.phase, profile: s.profile,
      });
    } catch (e) {
      d = { type: this.currentBet > s.bet ? 'fold' : 'check' };
    }
    const res = this.applyAction(i, d);
    if (res?.error) this.applyAction(i, { type: this.currentBet > s.bet ? 'call' : 'check' });
  }

  minRaiseTo(i) {
    const s = this.seats[i];
    const to = this.currentBet === 0 ? this.bb : this.currentBet + this.minRaise;
    return Math.min(to, s.bet + s.chips);
  }

  /** Ação vinda de um humano. */
  humanAction(userId, action) {
    const i = this.seatOf(userId);
    if (i < 0) return { error: 'Você não está sentado.' };
    if (i !== this.toAct || !this.handRunning()) return { error: 'Não é sua vez.' };
    this.seats[i].timeouts = 0;
    return this.applyAction(i, action);
  }

  applyAction(i, action, isTimeout = false) {
    const s = this.seats[i];
    const toCall = this.currentBet - s.bet;
    let { type } = action;
    let amount = Math.floor(Number(action.amount) || 0);
    const money = (c) => '$' + (c / 100).toFixed(2);

    if (type === 'check' && toCall > 0) return { error: 'Não dá para dar check: há aposta para pagar.' };
    if (type === 'call' && toCall <= 0) type = 'check';
    if (type === 'raise' && amount >= s.bet + s.chips) type = 'allin';
    if (type === 'raise') {
      const min = this.minRaiseTo(i);
      if (amount < min) return { error: `Aumento mínimo para ${money(min)}.` };
      if (amount <= this.currentBet) return { error: 'O aumento precisa superar a aposta atual.' };
    }

    clearTimeout(this.timer);
    this.inExtra = false;
    switch (type) {
      case 'fold':
        s.folded = true;
        s.lastAction = isTimeout ? 'Fold (tempo)' : 'Fold';
        break;
      case 'check':
        s.lastAction = isTimeout ? 'Check (tempo)' : 'Check';
        break;
      case 'call': {
        const a = Math.min(toCall, s.chips);
        s.chips -= a; s.bet += a; s.total += a;
        if (s.chips === 0) { s.allIn = true; s.lastAction = 'All-in'; } else s.lastAction = 'Call ' + money(a);
        break;
      }
      case 'raise':
      case 'allin': {
        const to = type === 'allin' ? s.bet + s.chips : amount;
        const add = to - s.bet;
        s.chips -= add; s.bet = to; s.total += add;
        if (s.chips === 0) s.allIn = true;
        if (to > this.currentBet) {
          const raiseSize = to - this.currentBet;
          if (raiseSize >= this.minRaise) this.minRaise = raiseSize;
          const wasBet = this.currentBet === 0;
          this.currentBet = to;
          for (const j of this.canActIdx()) if (j !== i) this.seats[j].acted = false;
          s.lastAction = s.allIn ? 'All-in ' + money(to) : (wasBet ? 'Bet ' : 'Raise ') + money(to);
        } else {
          s.lastAction = s.allIn ? 'All-in' : 'Call';
        }
        break;
      }
      default:
        return { error: 'Ação inválida.' };
    }
    s.acted = true;
    this.push(`${s.name}: ${s.lastAction}`);
    this.afterAction(i);
    return { ok: true };
  }

  afterAction(i) {
    if (!this.handRunning()) return;
    const live = this.liveIdx();
    if (live.length === 1) return this.finishByFold(live[0]);
    if (this.roundComplete()) return this.endStreet();
    const from = i ?? this.toAct;
    if (i === null && this.toAct >= 0 && this.seats[this.toAct] && !this.seats[this.toAct].folded) {
      this.changed();
      return; // alguém saiu fora da vez; a vez continua com quem estava
    }
    const nxt = this.next(from, (s) => s.inHand && !s.folded && !s.allIn && (!s.acted || s.bet < this.currentBet));
    if (nxt < 0) return this.endStreet();
    this.setTurn(nxt);
  }

  endStreet() {
    clearTimeout(this.timer);
    this.toAct = -1;
    for (const s of this.seats) if (s) { s.bet = 0; s.acted = false; if (s.inHand && !s.folded && !s.allIn) s.lastAction = ''; }
    this.currentBet = 0;
    this.minRaise = this.bb;
    if (this.phase === 'river') return this.showdown();

    const draw = (n) => { this.deck.pop(); for (let k = 0; k < n; k++) this.board.push(this.deck.pop()); };
    if (this.phase === 'preflop') { draw(3); this.phase = 'flop'; }
    else if (this.phase === 'flop') { draw(1); this.phase = 'turn'; }
    else if (this.phase === 'turn') { draw(1); this.phase = 'river'; }

    if (this.canActIdx().length <= 1) {
      // todos all-in: mostra as cartas e corre o board
      this.runout = true;
      for (const i of this.liveIdx()) this.seats[i].showCards = true;
      this.changed();
      this.pending = setTimeout(() => { this.pending = null; this.endStreet(); }, this.delay(1400));
      return;
    }
    const first = this.next(this.dealer, (s) => s.inHand && !s.folded && !s.allIn);
    this.setTurn(first);
  }

  finishByFold(winnerIdx) {
    clearTimeout(this.timer);
    const w = this.seats[winnerIdx];
    const pot = this.pot();
    w.chips += pot;
    this.push(`${w.name} ganhou $${(pot / 100).toFixed(2)}`);
    this.endHand({ byFold: true, winners: [{ seat: winnerIdx, name: w.name, amount: pot, hand: '' }], pots: [{ amount: pot, winners: [winnerIdx] }] });
  }

  showdown() {
    const live = this.liveIdx();
    const hands = {};
    for (const i of live) {
      hands[i] = bestHand([...this.seats[i].hole, ...this.board]);
      this.seats[i].showCards = true;
    }
    // side pots
    const contributors = this.inHandIdx().filter((i) => this.seats[i].total > 0);
    const levels = [...new Set(contributors.map((i) => this.seats[i].total))].sort((a, b) => a - b);
    const pots = [];
    let prev = 0;
    let carry = 0;
    for (const L of levels) {
      let amount = carry;
      for (const i of contributors) {
        const t = this.seats[i].total;
        amount += Math.min(t, L) - Math.min(t, prev);
      }
      prev = L;
      const elig = live.filter((i) => this.seats[i].total >= L);
      if (!elig.length) { carry = amount; continue; }
      carry = 0;
      const last = pots[pots.length - 1];
      if (last && last.elig.join() === elig.join()) last.amount += amount;
      else pots.push({ amount, elig });
    }
    if (carry && pots.length) pots[pots.length - 1].amount += carry;

    const won = {};
    const outPots = [];
    for (const p of pots) {
      let best = null;
      let winners = [];
      for (const i of p.elig) {
        const c = best ? compareScores(hands[i].score, best) : 1;
        if (c > 0) { best = hands[i].score; winners = [i]; } else if (c === 0) winners.push(i);
      }
      // ordem a partir do dealer para o centavo ímpar
      winners.sort((a, b) => ((a - this.dealer - 1 + this.maxSeats) % this.maxSeats) - ((b - this.dealer - 1 + this.maxSeats) % this.maxSeats));
      const share = Math.floor(p.amount / winners.length);
      let rem = p.amount - share * winners.length;
      for (const w of winners) {
        const amt = share + (rem-- > 0 ? 1 : 0);
        this.seats[w].chips += amt;
        won[w] = (won[w] || 0) + amt;
      }
      outPots.push({ amount: p.amount, winners });
    }
    const winners = Object.entries(won).map(([i, amount]) => {
      const s = this.seats[+i];
      this.push(`${s.name} ganhou $${(amount / 100).toFixed(2)} com ${hands[i].name}`);
      return { seat: +i, name: s.name, amount, hand: hands[i].name, cards: hands[i].cards };
    });
    const shown = live.map((i) => ({ seat: i, hand: hands[i].name }));
    this.endHand({ byFold: false, winners, pots: outPots, shown });
  }

  endHand(result) {
    clearTimeout(this.timer);
    this.phase = 'showdown';
    this.toAct = -1;
    this.lastResult = result;
    const botEnd = this.bots().filter((s) => s.inHand).reduce((a, s) => a + s.chips, 0);
    const houseDelta = botEnd - this.botStartChips;
    const stacks = this.humans().map((s) => ({ userId: s.userId, chips: s.chips }));
    this.emit('handEnd', { stacks, houseDelta, handNo: this.handNo });
    this.changed();

    this.pending = setTimeout(() => {
      this.pending = null;
      // humanos saindo ou sem fichas
      this.seats.forEach((s, i) => {
        if (s && !s.isBot && (s.leaving || s.chips === 0)) this.removeHuman(i);
      });
      for (const s of this.seats) if (s) { s.inHand = false; s.hole = []; s.showCards = false; s.lastAction = ''; s.total = 0; }
      this.board = [];
      this.phase = 'waiting';
      this.manageBots();
      this.changed();
      this.maybeStart();
    }, this.delay(result.byFold ? 2500 : 5500));
  }

  // ---------- visão para o cliente ----------
  publicState(userId) {
    const mine = this.seatOf(userId);
    const reveal = (s, i) => i === mine || s.showCards;
    const seats = this.seats.map((s, i) => {
      if (!s) return null;
      return {
        name: s.name, isBot: s.isBot, chips: s.chips, bet: s.bet, folded: s.folded, allIn: s.allIn,
        inHand: s.inHand, sittingOut: s.sittingOut, leaving: s.leaving, lastAction: s.lastAction,
        style: s.isBot ? s.profile.style : null,
        cards: s.inHand ? (reveal(s, i) ? s.hole : s.hole.map(() => null)) : [],
      };
    });
    let me = null;
    if (mine >= 0) {
      const s = this.seats[mine];
      const toCall = Math.max(0, Math.min(this.currentBet - s.bet, s.chips));
      me = {
        seat: mine, toCall, canCheck: toCall === 0, myTurn: this.toAct === mine && this.handRunning(),
        minRaiseTo: this.minRaiseTo(mine), maxRaiseTo: s.bet + s.chips, sittingOut: s.sittingOut,
        canRaise: s.chips > toCall,
        hand: s.inHand && s.hole.length ? bestHand([...s.hole, ...this.board]).name : null,
      };
    }
    return {
      id: this.id, name: this.name, sb: this.sb, bb: this.bb, minBuyin: this.minBuyin, maxBuyin: this.maxBuyin,
      phase: this.phase, phaseLabel: PHASE_LABEL[this.phase], board: this.board, pot: this.pot(), currentBet: this.currentBet,
      toAct: this.toAct, deadline: this.deadline, turnMs: this.turnMs, inExtra: this.inExtra, extraMs: this.extraMs,
      queue: this.queue.map((q) => q.name), queuedMe: this.queue.some((q) => q.userId === userId), serverNow: Date.now(), dealer: this.dealer,
      sbIdx: this.sbIdx, bbIdx: this.bbIdx, handNo: this.handNo, seats, me, lastResult: this.lastResult,
      feed: this.feed.slice(-12),
    };
  }

  summary() {
    return {
      id: this.id, name: this.name, sb: this.sb, bb: this.bb, minBuyin: this.minBuyin, maxBuyin: this.maxBuyin,
      maxSeats: this.maxSeats, humans: [...this.humans().map((s) => s.name), ...this.queue.map((q) => q.name)], bots: this.bots().length, phase: this.phase,
    };
  }
}
