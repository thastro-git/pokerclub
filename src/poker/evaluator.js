import { RANK_VALUE, rankName } from './cards.js';

/**
 * Avalia 5 cartas. Retorna um array de pontuação comparável lexicograficamente:
 * [categoria, desempates...]
 * 0 Carta Alta, 1 Par, 2 Dois Pares, 3 Trinca, 4 Sequência, 5 Flush,
 * 6 Full House, 7 Quadra, 8 Straight Flush (14 = Royal Flush)
 */
export function eval5(cs) {
  const r = cs.map((c) => RANK_VALUE[c[0]]).sort((a, b) => b - a);
  const flush = cs.every((c) => c[1] === cs[0][1]);
  let straightHigh = 0;
  if (new Set(r).size === 5) {
    if (r[0] - r[4] === 4) straightHigh = r[0];
    else if (r[0] === 14 && r[1] === 5) straightHigh = 5; // A-2-3-4-5
  }
  const cnt = {};
  for (const x of r) cnt[x] = (cnt[x] || 0) + 1;
  const g = Object.entries(cnt)
    .map(([v, c]) => [c, +v])
    .sort((a, b) => b[0] - a[0] || b[1] - a[1]);

  if (straightHigh && flush) return [8, straightHigh];
  if (g[0][0] === 4) return [7, g[0][1], g[1][1]];
  if (g[0][0] === 3 && g[1][0] === 2) return [6, g[0][1], g[1][1]];
  if (flush) return [5, ...r];
  if (straightHigh) return [4, straightHigh];
  if (g[0][0] === 3) return [3, g[0][1], ...g.slice(1).map((x) => x[1])];
  if (g[0][0] === 2 && g[1][0] === 2) return [2, g[0][1], g[1][1], g[2][1]];
  if (g[0][0] === 2) return [1, g[0][1], ...g.slice(1).map((x) => x[1])];
  return [0, ...r];
}

export function compareScores(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

const COMBOS = {};
function combos(n) {
  if (COMBOS[n]) return COMBOS[n];
  const out = [];
  for (let a = 0; a < n; a++)
    for (let b = a + 1; b < n; b++)
      for (let c = b + 1; c < n; c++)
        for (let d = c + 1; d < n; d++)
          for (let e = d + 1; e < n; e++) out.push([a, b, c, d, e]);
  return (COMBOS[n] = out);
}

/** Melhor mão de 5 entre 5 a 7 cartas. */
export function bestHand(cards) {
  if (cards.length < 5) {
    // pré-flop: só as cartas na mão
    const r = cards.map((c) => RANK_VALUE[c[0]]).sort((a, b) => b - a);
    if (!r.length) return { score: null, cards: [], name: '' };
    const pair = r.find((v, i) => r.indexOf(v) !== i);
    return { score: null, cards: [], name: pair ? `Par de ${rankName(pair, true)}` : `Carta Alta: ${rankName(r[0])}` };
  }
  let best = null;
  let bestCards = null;
  for (const idx of combos(cards.length)) {
    const five = idx.map((i) => cards[i]);
    const s = eval5(five);
    if (!best || compareScores(s, best) > 0) {
      best = s;
      bestCards = five;
    }
  }
  return { score: best, cards: bestCards, name: handName(best) };
}

/** Só a pontuação (mais rápido para simulações). */
export function bestScore(cards) {
  let best = null;
  for (const idx of combos(cards.length)) {
    const s = eval5(idx.map((i) => cards[i]));
    if (!best || compareScores(s, best) > 0) best = s;
  }
  return best;
}

export const CATEGORY_NAMES = [
  'Carta Alta', 'Par', 'Dois Pares', 'Trinca', 'Sequência', 'Flush', 'Full House', 'Quadra', 'Straight Flush',
];

export function handName(s) {
  const [cat, a, b] = s;
  switch (cat) {
    case 0: return `Carta Alta: ${rankName(a)}`;
    case 1: return `Par de ${rankName(a, true)}`;
    case 2: return `Dois Pares: ${rankName(a, true)} e ${rankName(b, true)}`;
    case 3: return `Trinca de ${rankName(a, true)}`;
    case 4: return `Sequência até ${rankName(a)}`;
    case 5: return `Flush, ${rankName(a)} alto`;
    case 6: return `Full House: ${rankName(a, true)} com ${rankName(b, true)}`;
    case 7: return `Quadra de ${rankName(a, true)}`;
    case 8: return a === 14 ? 'Royal Flush' : `Straight Flush até ${rankName(a)}`;
    default: return '';
  }
}

// ---------------------------------------------------------------------------
// Avaliador rápido (inteiros + bitmasks) usado nas simulações dos bots.
// Carta como inteiro: rank(2..14) * 4 + naipe(0..3). Pontuação: inteiro comparável.
// ---------------------------------------------------------------------------
const SUIT_IDX = { s: 0, h: 1, d: 2, c: 3 };
export const cardToInt = (c) => RANK_VALUE[c[0]] * 4 + SUIT_IDX[c[1]];

function straightHigh(m) {
  if (m & (1 << 14)) m |= 2; // Ás também vale 1
  for (let h = 14; h >= 5; h--) if (((m >> (h - 4)) & 31) === 31) return h;
  return 0;
}
const pack = (cat, k) => (cat << 20) | ((k[0] || 0) << 16) | ((k[1] || 0) << 12) | ((k[2] || 0) << 8) | ((k[3] || 0) << 4) | (k[4] || 0);

export function fastScore(ints) {
  const cnt = new Uint8Array(15);
  const sm = [0, 0, 0, 0];
  const sc = [0, 0, 0, 0];
  let mask = 0;
  for (const c of ints) {
    const r = c >> 2, s = c & 3;
    cnt[r]++; sm[s] |= 1 << r; sc[s]++; mask |= 1 << r;
  }
  let f = -1;
  for (let s = 0; s < 4; s++) if (sc[s] >= 5) f = s;
  if (f >= 0) {
    const sf = straightHigh(sm[f]);
    if (sf) return pack(8, [sf]);
  }
  let quad = 0; const trips = []; const pairs = []; const singles = [];
  for (let r = 14; r >= 2; r--) {
    if (cnt[r] === 4) quad = r;
    else if (cnt[r] === 3) trips.push(r);
    else if (cnt[r] === 2) pairs.push(r);
    else if (cnt[r] === 1) singles.push(r);
  }
  if (quad) {
    let k = 0;
    for (let r = 14; r >= 2; r--) if (r !== quad && cnt[r]) { k = r; break; }
    return pack(7, [quad, k]);
  }
  if (trips.length && (trips.length > 1 || pairs.length)) {
    return pack(6, [trips[0], trips.length > 1 ? Math.max(trips[1], pairs[0] || 0) : pairs[0]]);
  }
  if (f >= 0) {
    const k = [];
    for (let r = 14; r >= 2 && k.length < 5; r--) if (sm[f] & (1 << r)) k.push(r);
    return pack(5, k);
  }
  const st = straightHigh(mask);
  if (st) return pack(4, [st]);
  if (trips.length) return pack(3, [trips[0], ...singles.slice(0, 2)]);
  if (pairs.length >= 2) {
    const kick = Math.max(pairs[2] || 0, singles[0] || 0);
    return pack(2, [pairs[0], pairs[1], kick]);
  }
  if (pairs.length) return pack(1, [pairs[0], ...singles.slice(0, 3)]);
  return pack(0, singles.slice(0, 5));
}
