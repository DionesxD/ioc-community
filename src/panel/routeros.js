// Leitura dos formatos de texto do RouterOS.

const UNITS = { w: 604800e3, d: 86400e3, h: 3600e3, m: 60e3, s: 1e3, ms: 1, us: 0.001 };

/** "1d2h3m4s" ou "12ms340us" -> milissegundos; null quando não é duração. */
export function parseDuration(text) {
  if (typeof text !== 'string' || !/^(\d+(ms|us|w|d|h|m|s))+$/.test(text)) return null;
  let total = 0;
  for (const [, amount, unit] of text.matchAll(/(\d+)(ms|us|w|d|h|m|s)/g)) {
    total += Number(amount) * UNITS[unit];
  }
  return total;
}

export function parseNumber(text) {
  if (text === undefined || text === null || text === '') return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}
