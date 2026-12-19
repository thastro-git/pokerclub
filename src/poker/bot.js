import { fullDeck } from './cards.js';
import { cardToInt, fastScore } from './evaluator.js';

/** Personalidades dos bots: cada um joga de um jeito. */
export const BOT_STYLES = [
  { style: 'Tight-Agressivo', tight: 0.75, aggr: 0.75, bluff: 0.06 },
  { style: 'Loose-Agressivo', tight: 0.35, aggr: 0.8, bluff: 0.12 },
  { style: 'Tight-Passivo', tight: 0.8, aggr: 0.3, bluff: 0.02 },
  { style: 'Equilibrado', tight: 0.55, aggr: 0.55, bluff: 0.07 },
  { style: 'Calling Station', tight: 0.3, aggr: 0.25, bluff: 0.03 },
];

const BOT_NAMES = [
  'Ana', 'Bruno', 'Carla', 'Diego', 'Elisa', 'Felipe', 'Gabi', 'Heitor', 'Isa', 'Júlio',
  'Karina', 'Leo', 'Marina', 'Nico', 'Olívia', 'Paulo', 'Rita', 'Sergio', 'Tati', 'Vitor',
];

export function makeBot(usedNames = new Set()) {
  const free = BOT_NAMES.filter((n) => !usedNames.has('🤖 ' + n));
  const name = '🤖 ' + (free.length ? free[Math.floor(Math.random() * free.length)] : 'Bot' + Math.floor(Math.random() * 999));
  const base = BOT_STYLES[Math.floor(Math.random() * BOT_STYLES.length)];
  return { name, profile: { ...base } };
}

/** Probabilidade de vitória por simulação Monte Carlo contra N oponentes aleatórios. */
export function equity(hole, board, nOpp, iters = 300) {
  nOpp = Math.max(1, Math.min(nOpp, 5));
  const used = new Set([...hole, ...board]);
  const rest = fullDeck().filter((c) => !used.has(c)).map(cardToInt);
  const h = hole.map(cardToInt);
  const b = board.map(cardToInt);
  const need = 2 * nOpp + (5 - b.length);
  const d = rest.slice();
  let total = 0;
  for (let it = 0; it < iters; it++) {
    for (let i = 0; i < need; i++) {
      const j = i + Math.floor(Math.random() * (d.length - i));
      const t = d[i]; d[i] = d[j]; d[j] = t;
    }
    const fullBoard = b.concat(d.slice(2 * nOpp, need));
    const mine = fastScore(h.concat(fullBoard));
    let lost = false;
    let ties = 0;
    for (let o = 0; o < nOpp; o++) {
      const sc = fastScore([d[2 * o], d[2 * o + 1], ...fullBoard]);
      if (sc > mine) { lost = true; break; }
      if (sc === mine) ties++;
    }
    if (!lost) total += 1 / (ties + 1);
  }
  return total / iters;
}

const roundTo = (x, step) => Math.max(step, Math.round(x / step) * step);

/**
 * Decide a ação do bot.
 * v = { hole, board, nOpp, toCall, pot, chips, bet, currentBet, minRaiseTo, bb, phase, profile }
 * Retorna { type: 'fold'|'check'|'call'|'raise'|'allin', amount? (raise "para" o total) }
 */
export function decideBot(v) {
  const { hole, board, nOpp, toCall, pot, chips, bet, currentBet, minRaiseTo, bb, profile } = v;
  const eq = equity(hole, board, nOpp, board.length === 0 ? 250 : 350);
  const fair = 1 / (nOpp + 1);
  const rel = eq / fair; // >1 = melhor que a média da mesa
  const rnd = Math.random();
  const maxTo = bet + chips;
  const potAfterCall = pot + toCall;

  const sizeRaise = (frac) => {
    let to = currentBet + Math.max(roundTo(potAfterCall * frac, bb / 2), minRaiseTo - currentBet);
    to = Math.max(to, minRaiseTo);
    if (to >= maxTo * 0.7) return { type: 'allin' };
    return { type: 'raise', amount: to };
  };

  // Mão muito forte: valor
  const strong = rel > 2.3 - profile.aggr * 0.5 || eq > 0.8;
  const good = rel > 1.45 - profile.aggr * 0.25 + profile.tight * 0.2;

  if (toCall === 0) {
    if (strong && rnd < 0.55 + profile.aggr * 0.4) return sizeRaise(0.5 + Math.random() * 0.4);
    if (good && rnd < profile.aggr * 0.6) return sizeRaise(0.4 + Math.random() * 0.25);
    if (rnd < profile.bluff * (nOpp <= 2 ? 1.5 : 0.7)) return sizeRaise(0.5);
    return { type: 'check' };
  }

  const potOdds = toCall / (potAfterCall + toCall);
  const callAll = toCall >= chips;

  if (strong) {
    if (rnd < 0.35 + profile.aggr * 0.5 && !callAll) return sizeRaise(0.7 + Math.random() * 0.5);
    return callAll ? { type: 'allin' } : { type: 'call' };
  }
  // Exigência mínima de equidade cresce com o aperto do perfil e com o tamanho da aposta
  const pressure = toCall / Math.max(1, chips + bet);
  const needEq = potOdds * (0.85 + profile.tight * 0.5) + pressure * 0.15 * profile.tight;
  if (eq >= needEq || (toCall <= bb && v.phase === 'preflop' && rel > 0.9 - (1 - profile.tight) * 0.3)) {
    if (good && rnd < profile.aggr * 0.35 && !callAll) return sizeRaise(0.6);
    return callAll ? { type: 'allin' } : { type: 'call' };
  }
  if (rnd < profile.bluff * 0.5 && !callAll && nOpp <= 2) return sizeRaise(0.75);
  return { type: 'fold' };
}
