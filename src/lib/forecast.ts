import type { Recurring } from './plans';
import type { Transaction } from './transactions';

export interface Forecast {
  spent: number;
  /** Tagihan rutin bulan ini yang belum dicatat dan jatuh tempo setelah hari ini. */
  upcoming: number;
  /** Rata-rata harian pengeluaran di luar tagihan rutin yang sudah dicatat. */
  dailyRate: number;
  projected: number;
  daysLeft: number;
  /** false kalau data hari berjalan terlalu sedikit (< 5 hari) untuk perkiraan yang masuk akal. */
  reliable: boolean;
  lastMonthSpent: number;
}

const dim = (y: number, m: number) => new Date(y, m, 0).getDate();

/**
 * Perkiraan total pengeluaran bulan berjalan = yang sudah keluar + tagihan rutin yang belum jatuh tempo
 * + laju harian (di luar tagihan rutin yang sudah dibayar) x sisa hari. Transfer dan top up investasi tidak dihitung.
 */
export function forecastMonth(txs: Transaction[], recurring: Recurring[], today: string): Forecast {
  const month = today.slice(0, 7);
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const d = Number(today.slice(8, 10));
  const total = dim(y, m);
  const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
  let spent = 0;
  let lastMonthSpent = 0;
  for (const t of txs) {
    if (t.type !== 'expense' || t.category === 'Transfer') continue;
    if (t.date.startsWith(month) && t.date <= today) spent += t.total;
    else if (t.date.startsWith(prev)) lastMonthSpent += t.total;
  }
  const rules = recurring.filter((r) => r.type === 'expense' && !r.toAccount);
  let upcoming = 0;
  let paidRecurring = 0;
  for (const r of rules) {
    const due = Math.min(r.day, total);
    if (r.lastDone === month) { if (due <= d) paidRecurring += r.total; } else if (due > d) upcoming += r.total;
  }
  const daysLeft = Math.max(0, total - d);
  const dailyRate = Math.max(0, spent - paidRecurring) / Math.max(1, d);
  return {
    spent, upcoming, dailyRate, daysLeft, lastMonthSpent,
    projected: Math.round(spent + upcoming + dailyRate * daysLeft),
    reliable: d >= 5,
  };
}
