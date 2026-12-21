/**
 * Memecah satu struk menjadi beberapa transaksi per kategori.
 * Jumlah semua kelompok selalu sama dengan total struk: selisih (pajak, diskon, pembulatan, barang yang tidak terbaca)
 * dimasukkan ke satu kategori yang dipilih pengguna, bukan dibuang atau ditebak.
 */
export interface SplitItem { name: string; amount: number }
export interface SplitGroup { category: string; total: number; names: string[] }
export interface SplitResult {
  groups: SplitGroup[];
  /** total − jumlah barang (bisa negatif bila ada diskon). */
  residual: number;
  /** 'empty' = ada kelompok bernilai nol atau negatif sehingga tidak bisa disimpan. */
  error: 'empty' | null;
}

export function splitReceipt(items: SplitItem[], cats: string[], total: number, residualCategory: string): SplitResult {
  const order: string[] = [];
  const map = new Map<string, SplitGroup>();
  items.forEach((it, i) => {
    const cat = cats[i] || residualCategory;
    let g = map.get(cat);
    if (!g) { g = { category: cat, total: 0, names: [] }; map.set(cat, g); order.push(cat); }
    g.total += it.amount;
    g.names.push(it.name);
  });
  const sum = items.reduce((s, i) => s + i.amount, 0);
  const residual = total - sum;
  if (residual !== 0) {
    let g = map.get(residualCategory);
    if (!g) { g = { category: residualCategory, total: 0, names: [] }; map.set(residualCategory, g); order.push(residualCategory); }
    g.total += residual;
  }
  const groups = order.map((c) => map.get(c) as SplitGroup);
  const error = groups.some((g) => g.total <= 0) ? 'empty' : null;
  return { groups, residual, error };
}

/** Keterangan transaksi hasil pecahan: "Toko (barang A, barang B)", dipotong ke batas panjang. */
export function splitDescription(merchant: string, names: string[], max: number): string {
  const base = merchant.trim();
  if (!names.length) return base.slice(0, max);
  return `${base} (${names.join(', ')})`.slice(0, max);
}
