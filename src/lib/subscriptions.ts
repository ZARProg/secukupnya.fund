import type { Recurring } from './plans';
import type { Transaction } from './transactions';

export interface SubscriptionGuess {
  /** Kunci stabil (deskripsi ternormalisasi + kategori) untuk fitur "abaikan". */
  key: string;
  description: string;
  category: string;
  account: string;
  total: number;
  day: number;
  /** Jumlah bulan berbeda yang polanya cocok. */
  months: number;
  /** Bulan (yyyy-MM) transaksi terakhir yang cocok. */
  lastMonth: string;
}

export const norm = (d: string) =>
  d.toLowerCase().replace(/#[\p{L}\p{N}_-]+/gu, ' ').replace(/[0-9]+/g, ' ').replace(/[^\p{L}\s]/gu, ' ').replace(/\s+/g, ' ').trim();

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};
const mode = (xs: string[]) => {
  const c = new Map<string, number>();
  for (const x of xs) c.set(x, (c.get(x) ?? 0) + 1);
  return [...c.entries()].sort((a, b) => b[1] - a[1])[0][0];
};
const monthIndex = (m: string) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1;

/**
 * Cari pengeluaran yang tampak berlangganan: deskripsi sama (angka dan #tag diabaikan), muncul di >= 3 bulan berbeda,
 * tidak lompat lebih dari satu bulan, nominal dalam kisaran 15% dari median, tanggalnya dekat (selisih <= 5 hari),
 * dan masih aktif (transaksi terakhir <= 45 hari lalu). Yang sudah punya aturan tagihan rutin atau diabaikan tidak ditampilkan.
 */
export function detectSubscriptions(
  txs: Transaction[], recurring: Recurring[], today: string, dismissed: string[] = [],
): SubscriptionGuess[] {
  const have = new Set(recurring.map((r) => norm(r.description)).filter(Boolean));
  const groups = new Map<string, Transaction[]>();
  for (const t of txs) {
    if (t.type !== 'expense' || !t.date || t.total <= 0 || t.category === 'Transfer') continue;
    const n = norm(t.description);
    if (n.length < 3) continue;
    const k = `${n}|${t.category}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(t);
  }
  const t0 = new Date(`${today}T00:00:00`).getTime();
  const out: SubscriptionGuess[] = [];
  for (const [key, list] of groups) {
    const name = key.split('|')[0];
    if (have.has(name) || dismissed.includes(key)) continue;
    // satu transaksi per bulan (ambil yang terakhir)
    const byMonth = new Map<string, Transaction>();
    for (const t of [...list].sort((a, b) => a.date.localeCompare(b.date))) byMonth.set(t.date.slice(0, 7), t);
    const months = [...byMonth.keys()].sort();
    if (months.length < 3) continue;
    const recent = months.slice(-6);
    if (recent.length < 3) continue;
    let ok = true;
    for (let i = 1; i < recent.length; i++) if (monthIndex(recent[i]) - monthIndex(recent[i - 1]) > 2) ok = false;
    if (!ok) continue;
    const items = recent.map((m) => byMonth.get(m)!);
    const amt = median(items.map((t) => t.total));
    if (items.some((t) => Math.abs(t.total - amt) > amt * 0.15)) continue;
    const days = items.map((t) => Number(t.date.slice(8, 10)));
    const day = median(days);
    if (days.some((d) => Math.abs(d - day) > 5)) continue;
    const last = items[items.length - 1];
    if ((t0 - new Date(`${last.date}T00:00:00`).getTime()) / 86_400_000 > 45) continue;
    out.push({
      key, description: mode(items.map((t) => t.description.replace(/\s*#[\p{L}\p{N}_-]+/gu, '').trim() || t.description)),
      category: last.category, account: mode(items.map((t) => t.account)), total: amt, day: Math.min(Math.max(day, 1), 31),
      months: items.length, lastMonth: last.date.slice(0, 7),
    });
  }
  return out.sort((a, b) => b.total - a.total);
}
