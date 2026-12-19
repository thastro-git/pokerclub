import { randomInt } from 'crypto';

export const RANKS = '23456789TJQKA';
export const SUITS = 'shdc'; // espadas, copas, ouros, paus
export const RANK_VALUE = Object.fromEntries([...RANKS].map((r, i) => [r, i + 2]));

export function fullDeck() {
  const d = [];
  for (const r of RANKS) for (const s of SUITS) d.push(r + s);
  return d;
}

/** Embaralhamento Fisher-Yates com gerador criptográfico (justo). */
export function shuffledDeck() {
  const d = fullDeck();
  for (let i = d.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

const NAMES = {
  2: ['Dois', 'Dois'], 3: ['Três', 'Treses'], 4: ['Quatro', 'Quatros'], 5: ['Cinco', 'Cincos'],
  6: ['Seis', 'Seis'], 7: ['Sete', 'Setes'], 8: ['Oito', 'Oitos'], 9: ['Nove', 'Noves'],
  10: ['Dez', 'Dezes'], 11: ['Valete', 'Valetes'], 12: ['Dama', 'Damas'], 13: ['Rei', 'Reis'], 14: ['Ás', 'Ases'],
};
export const rankName = (v, plural = false) => NAMES[v][plural ? 1 : 0];
