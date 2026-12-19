import assert from 'assert';
import { bestHand, compareScores } from '../src/poker/evaluator.js';
import { Table } from '../src/poker/table.js';

// --- avaliador ---
const h = (s) => bestHand(s.split(' '));
assert.equal(h('As Ks Qs Js Ts 2d 3c').name, 'Royal Flush');
assert.equal(h('5h 4h 3h 2h Ah Kd Kc').name, 'Straight Flush até Cinco');
assert.equal(h('9c 9d 9h 9s 2d 3c 4h').name, 'Quadra de Noves');
assert.equal(h('Kc Kd Kh 2s 2d 3c 4h').name, 'Full House: Reis com Dois');
assert.equal(h('Ac 5c 9c Jc 2c 3d 4h').name.startsWith('Flush'), true);
assert.equal(h('Ad 2c 3h 4s 5d Kc Qh').name, 'Sequência até Cinco');
assert.equal(h('7c 7d 7h As Kd 3c 2h').name, 'Trinca de Setes');
assert.equal(h('Jc Jd 4h 4s Ad 3c 2h').name, 'Dois Pares: Valetes e Quatros');
assert.equal(h('Qc Qd 9h 7s 5d 3c 2h').name, 'Par de Damas');
assert.equal(h('Ac Jd 9h 7s 5d 3c 2h').name, 'Carta Alta: Ás');
assert(compareScores(h('As Ad Kc 7s 5d 3c 2h').score, h('As Ad Qc 7s 5d 3c 2h').score) > 0, 'kicker');
assert(compareScores(h('6d 2c 3h 4s 5d Kc Qh').score, h('Ad 2c 3h 4s 5d Kc Qh').score) > 0, 'roda');
console.log('avaliador OK');

// --- motor: só bots, modo rápido ---
const N = Number(process.argv[2] || 300);
const t = new Table({ id: 't', name: 'Teste', sb: 5, bb: 10, minBuyin: 400, maxBuyin: 1000, fast: true, requireHuman: false, botTarget: 6 });
let hands = 0;
let houseSum = 0;
t.on('handEnd', ({ houseDelta }) => {
  houseSum += houseDelta;
  hands++;
});
t.manageBots();
t.maybeStart();

const start = Date.now();
await new Promise((resolve, reject) => {
  let lastHand = 0;
  let lastChange = Date.now();
  const iv = setInterval(() => {
    // invariantes durante a mão: soma de fichas + pote não muda
    if (hands !== lastHand) { lastHand = hands; lastChange = Date.now(); }
    if (hands >= N) { clearInterval(iv); resolve(); }
    if (Date.now() - lastChange > 15000) { clearInterval(iv); reject(new Error('travou na mão ' + t.handNo + ' fase ' + t.phase)); }
  }, 50);
  t.on('update', () => {
    if (!t.handRunning()) return;
    const sum = t.seats.reduce((a, s) => a + (s && s.inHand ? s.chips + s.total : 0), 0);
    if (t._handTotal === undefined || t._hn !== t.handNo) { t._handTotal = sum; t._hn = t.handNo; }
    if (sum !== t._handTotal) reject(new Error(`fichas mudaram na mão ${t.handNo}: ${t._handTotal} -> ${sum}`));
  });
});
for (const s of t.seats) if (s) assert(s.chips >= 0 && Number.isInteger(s.chips));
console.log(`motor OK: ${hands} mãos em ${((Date.now() - start) / 1000).toFixed(1)}s (fichas conservadas; houseDelta=${houseSum} esperado 0 quando só há bots)`);
assert.equal(houseSum, 0);
process.exit(0);
