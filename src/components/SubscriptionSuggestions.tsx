import { useMemo, useState } from 'react';
import { Repeat, X } from 'lucide-react';
import { useT } from '@/i18n';
import { usePlans } from '@/hooks/usePlans';
import { usePrivacy } from '@/hooks/usePrivacy';
import { detectSubscriptions } from '@/lib/subscriptions';
import { getCategoryMeta } from '@/lib/categories';
import { todayISO } from '@/lib/date';
import type { Transaction } from '@/lib/transactions';

const KEY = 'budgettracker.subdismiss.v1';
const read = (): string[] => {
  try { const v = JSON.parse(localStorage.getItem(KEY) ?? '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; }
};

/** Saran tagihan rutin dari pola transaksi: langganan yang berulang tiap bulan tapi belum dibuatkan aturan. */
export function SubscriptionSuggestions({ transactions }: { transactions: Transaction[] }) {
  const { t } = useT();
  const { money } = usePrivacy();
  const { recurring, addRecurring } = usePlans();
  const [dismissed, setDismissed] = useState<string[]>(read);
  const guesses = useMemo(
    () => detectSubscriptions(transactions, recurring, todayISO(), dismissed).slice(0, 5),
    [transactions, recurring, dismissed],
  );
  if (guesses.length === 0) return null;

  const dismiss = (key: string) => {
    const next = [...dismissed, key].slice(-100);
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* abaikan */ }
    setDismissed(next);
  };

  return (
    <section data-testid="sub-suggestions" aria-labelledby="sub-title" className="rounded-2xl bg-lime p-5 text-night sm:p-6">
      <h2 id="sub-title" className="flex items-center gap-2 text-base font-bold"><Repeat className="h-4 w-4" aria-hidden="true" />{t('subs.title')}</h2>
      <p className="mt-1 text-sm text-night/75">{t('subs.intro')}</p>
      <ul className="mt-4 space-y-2">
        {guesses.map((g) => {
          const Icon = getCategoryMeta(g.category, 'expense').icon;
          return (
            <li key={g.key} data-testid="sub-item" className="flex items-center gap-3 rounded-2xl bg-white/70 p-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-night text-white"><Icon className="h-4 w-4" aria-hidden="true" /></span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-bold">{g.description}</p>
                <p className="truncate text-xs text-night/70">{money(g.total)} · {t('subs.pattern', { day: g.day, n: g.months })}</p>
              </div>
              <button type="button" data-testid="sub-add"
                onClick={() => addRecurring({ type: 'expense', description: g.description, category: g.category, account: g.account, total: g.total, day: g.day, lastDone: g.lastMonth })}
                className="shrink-0 rounded-full bg-night px-3 py-1.5 text-xs font-bold text-white">{t('subs.add')}</button>
              <button type="button" onClick={() => dismiss(g.key)} aria-label={t('subs.ignore', { name: g.description })}
                className="grid h-9 w-9 shrink-0 place-items-center rounded-full hover:bg-black/10"><X className="h-4 w-4" aria-hidden="true" /></button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
