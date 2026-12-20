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
for (let i = 0; i < 600 && t.handNo < 2; i++) await sleep(50);
assert(t.handNo >= 2, 'próxima mão começou');
assert(t.seatOf(2) >= 0, 'Maria sentou');
assert.equal(t.bots().length, 10, 'um bot saiu para dar lugar');
assert.equal(t.seats.filter(Boolean).length, 12);
console.log('✔ no fim da mão um bot saiu e a Maria entrou (2 humanos + 10 bots)');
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
process.exit(0);
