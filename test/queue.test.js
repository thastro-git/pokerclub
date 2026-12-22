import assert from 'assert';
import { Table } from '../src/poker/table.js';

// mesa de 12: um humano entra, bots completam os 12 lugares
const t = new Table({ id: 'q', name: 'Q', sb: 5, bb: 10, minBuyin: 200, maxBuyin: 1000, maxSeats: 12, turnMs: 60, extraMs: 60 });
const cashouts = [];
t.on('cashout', (c) => cashouts.push(c));
t.sit(1, 'Joao', 1000);
assert.equal(t.seats.filter(Boolean).length, 12, 'mesa completa com 12');
assert.equal(t.bots().length, 11);
console.log('✔ 1 humano + 11 bots');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// espera a mão começar
for (let i = 0; i < 100 && !t.handRunning(); i++) await sleep(50);
assert(t.handRunning(), 'mão começou');
// segundo humano entra no meio da mão: vai para a fila
const r = t.sit(2, 'Maria', 800);
assert.deepEqual(r, { queued: true });
assert.equal(t.publicState(2).queuedMe, true);
console.log('✔ jogador entra na fila durante a mão');

// tempo extra: quando for a vez do João, ele não age
let sawExtra = false;
t.on('update', () => { if (t.inExtra && t.toAct === t.seatOf(1)) sawExtra = true; });
for (let i = 0; i < 2400 && t.handNo < 2; i++) await sleep(50);
assert(t.handNo >= 2, 'próxima mão começou');
assert(t.seatOf(2) >= 0, 'Maria sentou');
assert.equal(t.humans().length, 2);
assert(t.bots().length <= 10, 'um bot saiu para dar lugar');
console.log(`✔ no fim da mão um bot saiu e a Maria entrou (2 humanos + ${t.bots().length} bots)`);
if (t.seats[t.seatOf(1)] && t.handNo >= 1) console.log(sawExtra ? '✔ tempo extra disparou para o João' : '(João não teve a vez na 1ª mão)');

// sair da fila devolve fichas
const t2 = new Table({ id: 'q2', name: 'Q2', sb: 5, bb: 10, minBuyin: 200, maxBuyin: 1000, maxSeats: 12 });
t2.on('cashout', (c) => cashouts.push(c));
t2.sit(1, 'A', 500);
for (let i = 0; i < 100 && !t2.handRunning(); i++) await sleep(50);
t2.sit(3, 'C', 700);
t2.leave(3);
assert(cashouts.some((c) => c.userId === 3 && c.chips === 700));
console.log('✔ sair da fila devolve as fichas');

// mesa nasce cheia, sem humanos
const t3 = new Table({ id: 'q3', name: 'Q3', sb: 5, bb: 10, minBuyin: 200, maxBuyin: 1000, maxSeats: 6 });
assert.equal(t3.bots().length, 6);
console.log('✔ mesa de 6 começa cheia (6 bots)');
// bot que perde tudo sai e não é reposto enquanto há humanos
t3.sit(9, 'Z', 500); // mesa cheia e parada: troca um bot na hora
assert.equal(t3.bots().length, 5);
t3.leave(9); // sem humanos: volta a ficar cheia
clearTimeout(t3.pending); t3.pending = null;
t3.sit(9, 'Z', 500);
clearTimeout(t3.pending); t3.pending = null;
assert.equal(t3.bots().length, 5);
t3.seats.find((x) => x && x.isBot).chips = 0;
t3.manageBots();
assert.equal(t3.bots().length, 4, 'bot quebrado não foi reposto');
assert.equal(t3.seats.filter((x) => !x).length, 1, 'lugar ficou vazio');
console.log('✔ quem perde tudo sai e o lugar fica vazio');
t3.leave(9);
assert.equal(t3.bots().length, 6, 'sem jogadores, a mesa volta cheia');
console.log('✔ sem jogadores reais, a mesa volta a ficar cheia');
process.exit(0);
