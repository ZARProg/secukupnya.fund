import { useMemo } from 'react';
import { LineChart } from 'lucide-react';
import { useT } from '@/i18n';
import { usePlans } from '@/hooks/usePlans';
import { usePrivacy } from '@/hooks/usePrivacy';
import { useBudgets } from '@/hooks/useBudgets';
import { forecastMonth } from '@/lib/forecast';
import { todayISO } from '@/lib/date';
import type { Transaction } from '@/lib/transactions';

/** Perkiraan total pengeluaran bulan ini, dibandingkan dengan total anggaran (kalau ada) atau bulan lalu. */
export function ForecastCard({ transactions }: { transactions: Transaction[] }) {
  const { t } = useT();
  const { money } = usePrivacy();
  const { recurring } = usePlans();
  const { budgets } = useBudgets();
  const f = useMemo(() => forecastMonth(transactions, recurring, todayISO()), [transactions, recurring]);
  const budgetTotal = Object.values(budgets).reduce((s, v) => s + v, 0);
  if (!f.reliable || f.spent === 0) return null;

  const ref = budgetTotal > 0 ? budgetTotal : f.lastMonthSpent;
  const scale = Math.max(f.projected, ref, 1);
  const over = ref > 0 && f.projected > ref;
  const diff = ref > 0 ? Math.abs(f.projected - ref) : 0;
  const refLabel = budgetTotal > 0 ? 'forecast.vsBudget' : 'forecast.vsLast';

  return (
    <section data-testid="forecast" aria-labelledby="fc-title" className="rise rounded-2xl border border-line bg-card p-5 shadow-card sm:p-6" style={{ '--d': '120ms' } as React.CSSProperties}>
      <h2 id="fc-title" className="flex items-center gap-2 text-base font-bold tracking-tight text-slate-900"><LineChart className="h-4 w-4 text-brand-600" aria-hidden="true" />{t('forecast.title')}</h2>
      <p className="mt-2 text-2xl font-bold tabular-nums text-slate-900" data-testid="forecast-value">{money(f.projected)}</p>
      <div className="mt-3 h-2.5 overflow-hidden rounded-full bg-slate-100" role="img" aria-label={t('forecast.bar', { spent: money(f.spent), projected: money(f.projected) })}>
        <div className="flex h-full" style={{ width: `${(f.projected / scale) * 100}%` }}>
          <span className="h-full bg-night" style={{ width: `${(f.spent / Math.max(f.projected, 1)) * 100}%` }} />
          <span className="h-full flex-1 bg-brand-300" />
        </div>
      </div>
      <p className="mt-2 text-xs text-slate-500">{t('forecast.detail', { spent: money(f.spent), upcoming: money(f.upcoming), days: f.daysLeft })}</p>
      {ref > 0 && (
        <p data-testid="forecast-vs" className={`mt-2 text-sm font-semibold ${over ? 'text-red-700' : 'text-emerald-700'}`}>
          {t(`${refLabel}.${over ? 'over' : 'under'}` as 'forecast.vsBudget.over', { amount: money(diff) })}
        </p>
      )}
    </section>
  );
}
