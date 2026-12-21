import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Camera, Check, ImagePlus, Loader2, Plus, TriangleAlert } from 'lucide-react';
import { useT, type MessageKey } from '@/i18n';
import { useRules } from '@/hooks/useRules';
import { EXPENSE_CATEGORIES } from '@/lib/categories';
import { todayISO } from '@/lib/date';
import { formatRupiah, parseRupiah, rupiahLabel } from '@/lib/format';
import { MAX_RECEIPT_AMOUNT, parseReceipt, parseScore, type Confidence, type ReceiptParse } from '@/lib/receipt';
import { splitDescription, splitReceipt } from '@/lib/receiptSplit';
import { checkImageFile, type OcrError, type OcrErrorCode, type OcrProgress } from '@/lib/receiptOcr';
import { loadMemory } from '@/lib/quickMemory';
import { matchRule } from '@/lib/rules';
import type { ToastState } from '@/components/Toast';
import type { Transaction, TransactionPayload } from '@/lib/transactions';
import type { Destination } from '@/hooks/useTransactions';

interface ReceiptScanProps {
  accounts: string[];
  transactions: Transaction[];
  sheetAvailable: boolean;
  batchReady?: boolean;
  onSave: (payload: TransactionPayload, destination: Destination) => Promise<void>;
  onSaveMany?: (payloads: TransactionPayload[], destination: Destination) => Promise<number>;
  onToast: (t: ToastState) => void;
  onSubmitted: () => void | Promise<void>;
  onManageAccounts: () => void;
}

type QStatus = 'pending' | 'working' | 'ready' | 'error' | 'saved' | 'skipped';
interface QItem {
  id: number;
  file: File | null;
  status: QStatus;
  parse?: ReceiptParse;
  preview?: string;
  conf?: number;
  error?: OcrErrorCode;
  detail?: string;
}
const FINAL: QStatus[] = ['saved', 'skipped'];
const MAX_BATCH = 10;
const DESCRIPTION_MAX = 100;

export function ReceiptScan({ accounts, transactions, sheetAvailable, batchReady = false, onSave, onSaveMany, onToast, onSubmitted, onManageAccounts }: ReceiptScanProps) {
  const { t } = useT();
  const [items, setItems] = useState<QItem[]>([]);
  const [cur, setCur] = useState<number | null>(null);
  const [prog, setProg] = useState<{ stage: OcrProgress['stage']; progress: number }>({ stage: 'prepare', progress: 0 });
  const [idleError, setIdleError] = useState<{ error: OcrErrorCode; detail?: string } | null>(null);
  const run = useRef(0);
  const seq = useRef(0);
  const started = useRef(new Set<number>());
  const picker = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);

  // Hentikan mesin OCR (dan bebaskan memori) saat panel ditutup.
  useEffect(() => {
    const counter = run;
    return () => {
      counter.current++;
      void import('@/lib/receiptOcr').then((m) => m.stopOcr());
    };
  }, []);

  const patch = useCallback((id: number, p: Partial<QItem>) => setItems((prev) => prev.map((i) => (i.id === id ? { ...i, ...p } : i))), []);

  const process = useCallback(async (item: QItem) => {
    const gen = run.current;
    const file = item.file;
    if (!file) return;
    patch(item.id, { status: 'working' });
    setProg({ stage: 'prepare', progress: 0 });
    try {
      const ocr = await import('@/lib/receiptOcr');
      const today = todayISO();
      const res = await ocr.scanReceiptImage(
        file,
        (p) => { if (gen === run.current) setProg({ stage: p.stage, progress: p.progress }); },
        (text, conf) => parseScore(parseReceipt(text, { today, ocrConfidence: conf }), conf),
      );
      if (gen !== run.current) return;
      const parse = parseReceipt(res.text, { today, ocrConfidence: res.confidence });
      patch(item.id, { status: 'ready', parse, preview: res.preview, conf: res.confidence, file: null, error: undefined, detail: undefined });
    } catch (e) {
      if (gen !== run.current) return;
      const code = (e as Partial<OcrError>)?.code;
      console.error('Receipt scan failed:', e);
      const detail = e instanceof Error && e.message && e.message !== code ? e.message.slice(0, 160) : undefined;
      const error: OcrErrorCode = code === 'engine' || code === 'read' || code === 'decode' ? code : 'read';
      // Satu foto saja yang gagal: kembali ke layar awal dengan pesan, seperti biasa.
      let only = false;
      setItems((prev) => { only = prev.length === 1; return only ? [] : prev.map((i) => (i.id === item.id ? { ...i, status: 'error', error, detail } : i)); });
      if (only) { setIdleError({ error, detail }); setCur(null); }
    }
  }, [patch]);

  // Antrean: satu foto dibaca pada satu waktu, sementara pengguna memeriksa yang sudah selesai.
  useEffect(() => {
    if (items.some((i) => i.status === 'working')) return;
    const next = items.find((i) => i.status === 'pending' && !started.current.has(i.id));
    if (!next) return;
    started.current.add(next.id);
    void process(next);
  }, [items, process]);

  const addFiles = useCallback((list: File[]) => {
    if (!list.length) return;
    let firstBad: OcrErrorCode | null = null;
    const good: File[] = [];
    for (const f of list) {
      const bad = checkImageFile(f);
      if (bad) firstBad = firstBad ?? bad; else good.push(f);
    }
    if (!good.length) { setIdleError(firstBad ? { error: firstBad } : null); return; }
    setIdleError(null);
    const room = Math.max(0, MAX_BATCH - items.filter((i) => !FINAL.includes(i.status)).length);
    const take = good.slice(0, room);
    if (!take.length) return;
    const added: QItem[] = take.map((file) => ({ id: ++seq.current, file, status: 'pending' as const }));
    setItems((prev) => [...prev, ...added]);
    setCur((c) => c ?? added[0].id);
  }, [items]);

  function onFiles(files: FileList | null) {
    addFiles(files ? Array.from(files) : []);
    if (picker.current) picker.current.value = '';
    if (camera.current) camera.current.value = '';
  }

  const open = items.filter((i) => !FINAL.includes(i.status));
  const current = items.find((i) => i.id === cur && !FINAL.includes(i.status)) ?? open[0] ?? null;
  const multi = items.length > 1;

  /** Setelah satu struk selesai (disimpan/dilewati): pindah ke berikutnya, atau tutup bila semua beres. */
  async function finish(id: number, status: 'saved' | 'skipped') {
    const after = items.map((i) => (i.id === id ? { ...i, status } : i));
    setItems(after);
    const rest = after.filter((i) => !FINAL.includes(i.status));
    if (rest.length) {
      const idx = after.findIndex((i) => i.id === id);
      const nxt = after.slice(idx + 1).find((i) => !FINAL.includes(i.status)) ?? rest[0];
      setCur(nxt.id);
      return;
    }
    if (after.length > 1) {
      const saved = after.filter((i) => i.status === 'saved').length;
      onToast({ kind: 'success', message: t('scan.done.all', { saved, skipped: after.length - saved }) });
    }
    await onSubmitted();
  }

  function cancelCurrent() {
    if (!current) return;
    run.current++;
    void import('@/lib/receiptOcr').then((m) => m.stopOcr());
    started.current.delete(current.id);
    if (items.length <= 1) { setItems([]); setCur(null); return; }
    void finish(current.id, 'skipped');
  }

  function retry(id: number) {
    // Foto asli sudah dilepas hanya untuk struk yang berhasil; yang gagal masih menyimpan file-nya.
    started.current.delete(id);
    patch(id, { status: 'pending', error: undefined, detail: undefined });
  }

  const statusLabel = (s: QStatus) => t(`scan.status.${s}` as MessageKey);

  const stepper = multi && (
    <div className="border-b border-line px-6 py-3" data-testid="scan-queue">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs font-bold text-slate-700" data-testid="scan-counter" aria-live="polite">
          {t('scan.multi.counter', { n: Math.max(1, items.findIndex((i) => i.id === current?.id) + 1), total: items.length })}
        </p>
        {open.length < MAX_BATCH && (
          <button type="button" onClick={() => picker.current?.click()} className="flex min-h-9 items-center gap-1 rounded-lg px-2 text-xs font-semibold text-brand-600 hover:bg-slate-100" data-testid="scan-add">
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />{t('scan.add')}
          </button>
        )}
      </div>
      <ol className="mt-2 flex flex-wrap gap-1.5" aria-label={t('scan.multi.list')}>
        {items.map((i, idx) => {
          const done = FINAL.includes(i.status);
          const active = i.id === current?.id;
          return (
            <li key={i.id}>
              <button
                type="button"
                disabled={done}
                onClick={() => setCur(i.id)}
                aria-current={active ? 'step' : undefined}
                aria-label={t('scan.multi.chip', { n: idx + 1, status: statusLabel(i.status) })}
                data-testid={`scan-step-${idx + 1}`}
                data-status={i.status}
                className={`flex h-9 min-w-9 items-center justify-center gap-1 rounded-full border px-3 text-xs font-bold tabular-nums transition-colors ${
                  active ? 'border-brand bg-brand text-white' : done ? 'border-line bg-slate-100 text-slate-500' : i.status === 'error' ? 'border-red-300 bg-red-50 text-red-800' : 'border-line bg-card text-slate-700 hover:bg-slate-50'
                }`}
              >
                {i.status === 'saved' ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : i.status === 'working' ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
                {idx + 1}
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );

  const inputs = (
    <>
      <input ref={picker} type="file" accept="image/*" multiple className="sr-only" tabIndex={-1} aria-label={t('scan.pick')} onChange={(e) => onFiles(e.target.files)} data-testid="scan-file" />
      <input ref={camera} type="file" accept="image/*" capture="environment" className="sr-only" tabIndex={-1} aria-label={t('scan.camera')} onChange={(e) => onFiles(e.target.files)} />
    </>
  );

  if (current && current.status === 'ready' && current.parse) {
    return (
      <div className="flex flex-1 flex-col">
        {stepper}
        <ReviewForm
          key={current.id}
          parse={current.parse}
          preview={current.preview ?? ''}
          ocrConfidence={current.conf ?? 0}
          accounts={accounts}
          transactions={transactions}
          sheetAvailable={sheetAvailable}
          batchReady={batchReady}
          multi={multi}
          remaining={open.length - 1}
          onSave={onSave}
          onSaveMany={onSaveMany}
          onToast={onToast}
          onSaved={() => finish(current.id, 'saved')}
          onManageAccounts={onManageAccounts}
          onRescan={() => (multi ? void finish(current.id, 'skipped') : (setItems([]), setCur(null)))}
        />
        {inputs}
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col" data-testid="receipt-scan">
      {stepper}
      <div className="flex-1 space-y-4 px-6 py-5">
        {!current && <p className="text-sm text-slate-600">{t('scan.intro')}</p>}

        {current && current.status !== 'error' ? (
          <div className="rounded-2xl border border-line bg-slate-50 p-5 text-center" role="status" aria-live="polite" data-testid="scan-working">
            <Loader2 className="mx-auto h-6 w-6 animate-spin text-brand-600" aria-hidden="true" />
            <p className="mt-3 text-sm font-semibold text-slate-800">
              {current.status === 'pending'
                ? t('scan.wait.queue')
                : prog.stage === 'prepare'
                  ? t('scan.stage.prepare')
                  : prog.stage === 'engine'
                    ? t('scan.stage.engine', { pct: Math.round(prog.progress * 100) })
                    : t('scan.stage.read', { pct: Math.round(prog.progress * 100) })}
            </p>
            <div className="mx-auto mt-3 h-1.5 max-w-xs overflow-hidden rounded-full bg-slate-200">
              <div className="h-full rounded-full bg-brand transition-all" style={{ width: `${current.status === 'pending' ? 0 : Math.round(prog.progress * 100)}%` }} />
            </div>
            <button type="button" onClick={cancelCurrent} className="mt-4 min-h-10 rounded-xl px-4 text-sm font-semibold text-slate-600 hover:bg-slate-200" data-testid="scan-cancel">
              {multi ? t('scan.skip') : t('scan.cancel')}
            </button>
          </div>
        ) : current ? (
          <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800" data-testid="scan-item-error">
            <p className="flex items-start gap-2 font-semibold"><TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{t('scan.fail.title')}</p>
            <p className="mt-1">{t(`scan.err.${current.error === 'cancelled' || !current.error ? 'read' : current.error}` as MessageKey)}</p>
            {current.detail && <p className="mt-1 break-words text-xs opacity-80">{t('scan.err.detail', { msg: current.detail })}</p>}
            <div className="mt-3 flex gap-2">
              <button type="button" onClick={() => retry(current.id)} className="min-h-10 rounded-xl border border-red-300 bg-card px-4 text-sm font-semibold text-red-800" data-testid="scan-item-retry">{t('scan.fail.retry')}</button>
              <button type="button" onClick={() => void finish(current.id, 'skipped')} className="min-h-10 rounded-xl px-4 text-sm font-semibold text-red-800 hover:bg-red-100" data-testid="scan-item-skip">{t('scan.skip')}</button>
            </div>
          </div>
        ) : (
          <>
            {idleError && (
              <div role="alert" className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800" data-testid="scan-error">
                <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <div className="min-w-0">
                  <p>{t(`scan.err.${idleError.error === 'cancelled' ? 'read' : idleError.error}` as MessageKey)}</p>
                  {idleError.detail && <p data-testid="scan-error-detail" className="mt-1 break-words text-xs opacity-80">{t('scan.err.detail', { msg: idleError.detail })}</p>}
                </div>
              </div>
            )}
            {accounts.length === 0 && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900" role="alert">
                {t('scan.noAccounts')}{' '}
                <button type="button" onClick={onManageAccounts} className="font-semibold underline">{t('accounts.pick.button')}</button>
              </div>
            )}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => picker.current?.click()}
                className="flex min-h-12 items-center justify-center gap-2 rounded-xl bg-brand px-4 text-sm font-bold text-white shadow-sm hover:bg-brand-dark"
                data-testid="scan-pick"
              >
                <ImagePlus className="h-4 w-4" aria-hidden="true" />
                {t('scan.pick')}
              </button>
              <button
                type="button"
                onClick={() => camera.current?.click()}
                className="flex min-h-12 items-center justify-center gap-2 rounded-xl border border-line bg-card px-4 text-sm font-bold text-slate-800 hover:bg-slate-50"
                data-testid="scan-camera"
              >
                <Camera className="h-4 w-4" aria-hidden="true" />
                {t('scan.camera')}
              </button>
            </div>
            <p className="text-xs text-slate-500">{t('scan.multi.hint')}</p>
            <p className="text-xs text-slate-500">{t('scan.tips')}</p>
            <p className="text-xs text-slate-500">{t('scan.first')}</p>
          </>
        )}
        {inputs}
      </div>
    </div>
  );
}

// ---------- Layar pemeriksaan ----------

const FIELD_NEEDS: Record<Confidence, boolean> = { high: false, medium: true, low: true };

function Field({ label, check, children, id }: { label: string; check: boolean; children: ReactNode; id: string }) {
  const { t } = useT();
  return (
    <div>
      <label htmlFor={id} className="mb-1 flex items-center gap-2 text-xs font-semibold text-slate-500">
        {label}
        {check && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800" data-testid={`check-${id}`}>{t('scan.check')}</span>}
      </label>
      {children}
    </div>
  );
}

function ReviewForm({
  parse, preview, ocrConfidence, accounts, transactions, sheetAvailable, batchReady, multi, remaining, onSave, onSaveMany, onToast, onSaved, onManageAccounts, onRescan,
}: {
  parse: ReceiptParse;
  preview: string;
  ocrConfidence: number;
  accounts: string[];
  transactions: Transaction[];
  sheetAvailable: boolean;
  batchReady: boolean;
  multi: boolean;
  remaining: number;
  onSave: ReceiptScanProps['onSave'];
  onSaveMany?: ReceiptScanProps['onSaveMany'];
  onToast: ReceiptScanProps['onToast'];
  onSaved: () => void | Promise<void>;
  onManageAccounts: () => void;
  onRescan: () => void;
}) {
  const { t } = useT();
  const { rules } = useRules();
  const today = todayISO();
  const mem = useMemo(() => loadMemory(), []);

  const [merchant, setMerchant] = useState(parse.merchant.value ?? '');
  const [date, setDate] = useState(parse.date.value ?? today);
  const [total, setTotal] = useState(parse.total.value ? formatRupiah(String(parse.total.value)) : '');
  const ruleHit = useMemo(() => (parse.merchant.value ? matchRule(rules, parse.merchant.value, 'expense') : null), [rules, parse.merchant.value]);
  const suggested = ruleHit?.rule.category ?? parse.categoryHint ?? '';
  const [category, setCategory] = useState(EXPENSE_CATEGORIES.includes(suggested) ? suggested : '');
  const [account, setAccount] = useState(accounts.includes(mem.lastAccount) ? mem.lastAccount : accounts.length === 1 ? accounts[0] : '');
  const [withItems, setWithItems] = useState(false);
  const [split, setSplit] = useState(false);
  const [itemCats, setItemCats] = useState<string[]>(() =>
    parse.items.map((i) => { const c = matchRule(rules, i.name, 'expense')?.rule.category ?? ''; return EXPENSE_CATEGORIES.includes(c) ? c : ''; }),
  );
  const savedCats = useRef(new Set<string>()); // kelompok yang sudah tersimpan bila penyimpanan beruntun terputus di tengah
  const [destination, setDestination] = useState<Destination>(sheetAvailable ? 'sheet' : 'local');
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Bidang yang sudah diubah pengguna tidak lagi diberi tanda "Periksa".
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const touch = (k: string) => setTouched((p) => (p[k] ? p : { ...p, [k]: true }));

  const needs = {
    merchant: !touched.merchant && (parse.merchant.value === null || FIELD_NEEDS[parse.merchant.confidence]),
    date: !touched.date && (parse.date.value === null || FIELD_NEEDS[parse.date.confidence]),
    total: !touched.total && (parse.total.value === null || FIELD_NEEDS[parse.total.confidence]),
    category: false,
  };

  const amount = parseRupiah(total);
  const description = useMemo(() => {
    const base = merchant.trim();
    if (!withItems || !parse.items.length) return base.slice(0, DESCRIPTION_MAX);
    const names = parse.items.map((i) => i.name).join(', ');
    return `${base} (${names})`.slice(0, DESCRIPTION_MAX);
  }, [merchant, withItems, parse.items]);

  const duplicate = useMemo(
    () => (amount > 0 ? transactions.find((tx) => tx.type === 'expense' && tx.date === date && tx.total === amount) ?? null : null),
    [transactions, date, amount],
  );

  const itemsSum = parse.items.reduce((s, i) => s + i.amount, 0);
  const canSplit = parse.items.length >= 2;
  const splitOn = split && canSplit;
  const plan = useMemo(
    () => (splitOn && amount > 0 && category ? splitReceipt(parse.items, itemCats, amount, category) : null),
    [splitOn, amount, category, parse.items, itemCats],
  );

  async function submit() {
    if (submitting) return;
    const e: Record<string, string> = {};
    if (!amount || amount <= 0 || amount > MAX_RECEIPT_AMOUNT) e.total = t('scan.err.total');
    if (!date) e.date = t('scan.err.date');
    if (!account) e.account = t('scan.err.account');
    if (!category) e.category = t('scan.err.category');
    setErrors(e);
    if (Object.keys(e).length) return;

    const target: Destination = sheetAvailable ? destination : 'local';
    const targetLabel = t(target === 'sheet' ? 'forms.saved.sheet' : 'forms.saved.local');

    if (splitOn) {
      const sp = splitReceipt(parse.items, itemCats, amount, category);
      if (sp.error) { setErrors({ split: t('scan.split.err') }); return; }
      const todo = sp.groups.filter((g) => !savedCats.current.has(g.category));
      const payloads: TransactionPayload[] = todo.map((g) => ({
        date, type: 'expense', category: g.category, account,
        description: splitDescription(merchant || g.category, g.names, DESCRIPTION_MAX) || g.category, total: g.total,
      }));
      setSubmitting(true);
      let done = sp.groups.length - todo.length;
      try {
        if (payloads.length > 1 && onSaveMany && !(target === 'sheet' && !batchReady)) {
          await onSaveMany(payloads, target);
          done += payloads.length;
        } else {
          for (let k = 0; k < payloads.length; k++) {
            await onSave(payloads[k], target);
            savedCats.current.add(todo[k].category);
            done++;
          }
        }
        onToast({ kind: 'success', message: t('scan.split.saved', { n: sp.groups.length, target: targetLabel }) });
        await onSaved();
      } catch (err) {
        console.error('Receipt split save failed:', err);
        const message = err instanceof Error ? err.message : '';
        onToast({
          kind: 'error',
          message: done > 0 && done < sp.groups.length
            ? t('scan.split.partial', { done, n: sp.groups.length, message: message || t('forms.toast.saveFailed') })
            : message ? t('forms.toast.saveFailedWith', { message }) : t('forms.toast.saveFailed'),
        });
      } finally {
        setSubmitting(false);
      }
      return;
    }

    setSubmitting(true);
    try {
      await onSave({ date, type: 'expense', category, account, description: description || category, total: amount }, target);
      onToast({ kind: 'success', message: t('scan.saved', { target: targetLabel }) });
      await onSaved();
    } catch (err) {
      console.error('Receipt save failed:', err);
      onToast({ kind: 'error', message: err instanceof Error ? t('forms.toast.saveFailedWith', { message: err.message }) : t('forms.toast.saveFailed') });
    } finally {
      setSubmitting(false);
    }
  }

  const warnings = parse.warnings;

  return (
    <div className="flex flex-1 flex-col" data-testid="scan-review">
      <div className="flex-1 space-y-4 px-6 py-5">
        <div>
          <h3 className="text-sm font-bold text-slate-900">{t('scan.review.title')}</h3>
          <p className="mt-1 text-xs text-slate-500">{t('scan.review.note')}</p>
        </div>

        <img src={preview} alt={t('scan.photo.alt')} className="max-h-56 w-full rounded-xl border border-line bg-slate-50 object-contain" />

        {warnings.length > 0 && (
          <ul className="space-y-1.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900" data-testid="scan-warnings">
            {warnings.map((w) => (
              <li key={w} className="flex items-start gap-2" data-warning={w}>
                <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {t(`scan.w.${w}` as MessageKey)}
              </li>
            ))}
          </ul>
        )}

        <Field id="scan-total" label={t('scan.f.total')} check={needs.total}>
          <input
            id="scan-total"
            className="form-input text-lg font-bold tabular-nums"
            inputMode="numeric"
            value={total}
            onChange={(e) => { setTotal(formatRupiah(e.target.value)); touch('total'); }}
            placeholder="0"
            aria-invalid={!!errors.total}
            data-testid="scan-total"
          />
          {errors.total && <p role="alert" className="mt-1 text-xs font-semibold text-red-600">{errors.total}</p>}
        </Field>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field id="scan-date" label={t('scan.f.date')} check={needs.date}>
            <input id="scan-date" type="date" className="form-input" value={date} max="2100-12-31" onChange={(e) => { setDate(e.target.value); touch('date'); }} data-testid="scan-date" />
            {errors.date && <p role="alert" className="mt-1 text-xs font-semibold text-red-600">{errors.date}</p>}
          </Field>
          <Field id="scan-merchant" label={t('scan.f.merchant')} check={needs.merchant}>
            <input id="scan-merchant" className="form-input" maxLength={DESCRIPTION_MAX} value={merchant} onChange={(e) => { setMerchant(e.target.value); touch('merchant'); }} data-testid="scan-merchant" />
          </Field>
          <Field id="scan-category" label={t('scan.f.category')} check={needs.category}>
            <select id="scan-category" className="form-input" value={category} onChange={(e) => setCategory(e.target.value)} aria-invalid={!!errors.category} data-testid="scan-category">
              {!category && <option value="">{t('scan.f.pickCategory')}</option>}
              {EXPENSE_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            {category && category === suggested && (
              <p className="mt-1 text-[11px] text-slate-500">{ruleHit ? t('scan.catFrom.rule') : t('scan.catFrom.known')}</p>
            )}
            {errors.category && <p role="alert" className="mt-1 text-xs font-semibold text-red-600">{errors.category}</p>}
          </Field>
          <Field id="scan-account" label={t('scan.f.account')} check={false}>
            <select id="scan-account" className="form-input" value={account} onChange={(e) => setAccount(e.target.value)} aria-invalid={!!errors.account} data-testid="scan-account">
              {!account && <option value="">{t('scan.f.pickAccount')}</option>}
              {accounts.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
            {accounts.length === 0 && (
              <button type="button" onClick={onManageAccounts} className="mt-1 text-xs font-semibold text-brand-600 underline">{t('accounts.pick.button')}</button>
            )}
            {errors.account && <p role="alert" className="mt-1 text-xs font-semibold text-red-600">{errors.account}</p>}
          </Field>
        </div>

        {duplicate && (
          <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900" role="status" data-testid="scan-dup">
            {t('scan.dup', { amount: rupiahLabel(duplicate.total), desc: duplicate.description || duplicate.category })}
          </p>
        )}

        {parse.items.length > 0 && (
          <section aria-label={t('scan.items.title', { n: parse.items.length })} className="rounded-xl border border-line p-3">
            <h4 className="text-xs font-bold text-slate-700">{t('scan.items.title', { n: parse.items.length })}</h4>
            <p className="text-[11px] text-slate-500">{t('scan.items.note')}</p>
            <ul className="mt-2 divide-y divide-slate-100 text-sm" data-testid="scan-items">
              {parse.items.map((i, idx) => (
                <li key={idx} className="py-1.5">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0 truncate text-slate-700">{i.qty && i.qty > 1 ? `${i.qty}× ` : ''}{i.name}</span>
                    <span className="shrink-0 tabular-nums text-slate-900">{rupiahLabel(i.amount)}</span>
                  </div>
                  {splitOn && (
                    <select
                      className="form-input mt-1 min-h-10 py-1 text-xs"
                      value={itemCats[idx] ?? ''}
                      aria-label={t('scan.split.item', { name: i.name })}
                      onChange={(e) => setItemCats((prev) => prev.map((c, k) => (k === idx ? e.target.value : c)))}
                      data-testid={`scan-item-cat-${idx}`}
                    >
                      <option value="">{category || t('scan.f.pickCategory')}</option>
                      {EXPENSE_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                  )}
                </li>
              ))}
            </ul>
            <p className="mt-1 text-right text-[11px] font-semibold text-slate-500">{t('scan.items.sum', { sum: rupiahLabel(itemsSum) })}</p>
            {canSplit && <label className="mt-2 flex min-h-10 cursor-pointer items-center gap-2 text-xs font-semibold text-slate-700">
              <input type="checkbox" checked={split} onChange={(e) => { setSplit(e.target.checked); setErrors((p) => ({ ...p, split: '' })); }} className="h-4 w-4 accent-brand" data-testid="scan-split" />
              {t('scan.split.toggle')}
            </label>}
            {splitOn && (
              <div className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600" data-testid="scan-split-panel">
                <p>{t('scan.split.note')}</p>
                {plan && plan.residual !== 0 && (
                  <p className="mt-1" data-testid="scan-split-residual">
                    {t('scan.split.residual', { amount: `${plan.residual < 0 ? '−' : ''}${rupiahLabel(Math.abs(plan.residual))}` })}
                  </p>
                )}
                {plan && (
                  <>
                    <p className="mt-2 font-semibold text-slate-700">{t('scan.split.preview', { n: plan.groups.length })}</p>
                    <ul className="mt-1 space-y-0.5" data-testid="scan-split-preview">
                      {plan.groups.map((g) => (
                        <li key={g.category} className="flex justify-between gap-3 tabular-nums"><span>{g.category}</span><span className="font-semibold text-slate-900">{rupiahLabel(g.total)}</span></li>
                      ))}
                    </ul>
                  </>
                )}
                {errors.split && <p role="alert" className="mt-2 font-semibold text-red-600">{errors.split}</p>}
              </div>
            )}
            <label className={`mt-1 flex min-h-10 cursor-pointer items-center gap-2 text-xs text-slate-600 ${splitOn ? 'hidden' : ''}`}>
              <input type="checkbox" checked={withItems} onChange={(e) => setWithItems(e.target.checked)} className="h-4 w-4 accent-brand" data-testid="scan-with-items" />
              {t('scan.items.include')}
            </label>
          </section>
        )}

        <details className="text-xs text-slate-500">
          <summary className="cursor-pointer font-semibold">{t('scan.raw')} · {Math.round(ocrConfidence)}%</summary>
          <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-[11px] text-slate-700" data-testid="scan-raw">{parse.lines.join('\n')}</pre>
        </details>

        {sheetAvailable && (
          <fieldset>
            <legend className="mb-2 text-xs font-semibold text-slate-500">{t('forms.field.saveTo')}</legend>
            <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
              {(['sheet', 'local'] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setDestination(d)}
                  aria-pressed={destination === d}
                  className={`rounded-lg py-2 text-xs font-semibold transition-all ${destination === d ? 'bg-card text-slate-900 shadow-xs' : 'text-slate-500 hover:text-slate-700'}`}
                >
                  {t(d === 'sheet' ? 'forms.dest.sheet' : 'forms.dest.local')}
                </button>
              ))}
            </div>
          </fieldset>
        )}
      </div>

      <div className="sticky bottom-0 flex gap-2 border-t border-slate-100 bg-card/95 px-6 py-4 backdrop-blur-md">
        <button type="button" onClick={onRescan} className="min-h-12 rounded-xl px-4 text-sm font-semibold text-slate-600 hover:bg-slate-100" data-testid="scan-rescan">
          {multi ? t('scan.skip') : t('scan.retry')}
        </button>
        <button
          type="button"
          onClick={() => void submit()}
          disabled={submitting}
          data-testid="scan-save"
          className="flex min-h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-brand text-sm font-bold text-white shadow-sm transition-all hover:bg-brand-dark active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitting ? <><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t('forms.saving')}</> : multi && remaining > 0 ? t('scan.save.next') : splitOn && plan && plan.groups.length > 1 ? t('scan.split.saveN', { n: plan.groups.length }) : t('scan.save')}
        </button>
      </div>
    </div>
  );
}
