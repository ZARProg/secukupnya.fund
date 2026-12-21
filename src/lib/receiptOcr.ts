/**
 * OCR struk di browser (tesseract.js). Foto TIDAK dikirim ke server mana pun: mesin dan data bahasa disajikan dari situs ini
 * (public/ocr, disalin oleh scripts/copy-ocr-assets.mjs) dan semua pemrosesan terjadi di perangkat.
 * Modul ini dimuat malas (dynamic import) supaya unduhan ±5 MB hanya terjadi saat fitur dipakai.
 */

export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_SIDE = 2400;
const MIN_WIDTH = 1100;

export type OcrStage = 'prepare' | 'engine' | 'read';
export interface OcrProgress { stage: OcrStage; progress: number }

export type OcrErrorCode = 'type' | 'size' | 'decode' | 'engine' | 'read' | 'cancelled';
export class OcrError extends Error {
  code: OcrErrorCode;
  constructor(code: OcrErrorCode, message?: string) {
    super(message ?? code);
    this.code = code;
  }
}

export function checkImageFile(file: { type: string; size: number }): OcrErrorCode | null {
  if (!/^image\/(jpeg|png|webp|gif|bmp)$/i.test(file.type)) return 'type';
  if (file.size > MAX_IMAGE_BYTES) return 'size';
  return null;
}

/** Ukuran hasil: sisi terpanjang dibatasi, foto kecil diperbesar supaya huruf cukup besar untuk dibaca. */
export function targetSize(w: number, h: number): { w: number; h: number } {
  let scale = 1;
  const longest = Math.max(w, h);
  if (longest > MAX_SIDE) scale = MAX_SIDE / longest;
  else if (w < MIN_WIDTH) scale = Math.min(2, MIN_WIDTH / w);
  return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) };
}

/** Regangkan kontras: abu-abu, lalu persentil 2% dan 98% dipetakan ke hitam dan putih. */
export function stretchContrast(gray: Uint8ClampedArray): void {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  const lowCut = gray.length * 0.02;
  const highCut = gray.length * 0.98;
  let acc = 0, lo = 0, hi = 255;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= lowCut) { lo = v; break; } }
  acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= highCut) { hi = v; break; } }
  if (hi - lo < 16) return; // sudah rata/kosong: jangan memperkuat noise
  const range = hi - lo;
  for (let i = 0; i < gray.length; i++) gray[i] = Math.max(0, Math.min(255, ((gray[i] - lo) * 255) / range));
}

async function decode(file: Blob): Promise<{ source: CanvasImageSource; width: number; height: number; close: () => void }> {
  try {
    // imageOrientation: 'from-image' menghormati EXIF (foto HP yang dipotret miring).
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
  } catch {
    // Cadangan untuk browser tanpa opsi di atas.
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.decoding = 'async';
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new OcrError('decode'));
        img.src = url;
      });
      return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) };
    } catch (e) {
      URL.revokeObjectURL(url);
      throw e instanceof OcrError ? e : new OcrError('decode');
    }
  }
}

/** Foto → kanvas hitam-putih berkontras tinggi dengan ukuran yang cocok untuk OCR. */
export async function prepareImage(file: Blob): Promise<{ canvas: HTMLCanvasElement; preview: string }> {
  const img = await decode(file);
  try {
    if (!img.width || !img.height) throw new OcrError('decode');
    const { w, h } = targetSize(img.width, img.height);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new OcrError('decode');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img.source, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h);
    const px = data.data;
    const gray = new Uint8ClampedArray(w * h);
    for (let i = 0, j = 0; i < px.length; i += 4, j++) gray[j] = (px[i] * 299 + px[i + 1] * 587 + px[i + 2] * 114) / 1000;
    stretchContrast(gray);
    for (let i = 0, j = 0; i < px.length; i += 4, j++) { px[i] = px[i + 1] = px[i + 2] = gray[j]; px[i + 3] = 255; }
    ctx.putImageData(data, 0, 0);
    // Pratinjau kecil untuk layar pemeriksaan (bukan hasil kontras), supaya pengguna membandingkan dengan fotonya sendiri.
    const pv = document.createElement('canvas');
    const ps = Math.min(1, 900 / Math.max(img.width, img.height));
    pv.width = Math.max(1, Math.round(img.width * ps));
    pv.height = Math.max(1, Math.round(img.height * ps));
    pv.getContext('2d')?.drawImage(img.source, 0, 0, pv.width, pv.height);
    return { canvas, preview: pv.toDataURL('image/jpeg', 0.8) };
  } finally {
    img.close();
  }
}

// ---------- Mesin OCR ----------

type TessWorker = import('tesseract.js').Worker;
let workerPromise: Promise<TessWorker> | null = null;
let onProgress: ((p: OcrProgress) => void) | null = null;

/** Batas diam saat memuat mesin: unduhan lambat tetap aman selama masih ada kemajuan. */
const ENGINE_IDLE_MS = 45_000;

const base = () => `${import.meta.env.BASE_URL.replace(/\/$/, '')}/ocr`;

async function getWorker(): Promise<TessWorker> {
  if (!workerPromise) {
    workerPromise = (async () => {
      const { createWorker } = await import('tesseract.js');
      const dir = base();
      // Mesin yang gagal berjalan (mis. WebAssembly diblokir browser lama) tidak selalu melempar error, kadang hanya diam.
      // Karena itu error dari worker ditangkap, dan tanpa kabar selama ENGINE_IDLE_MS dianggap gagal dengan pesan yang jelas.
      const worker = await new Promise<TessWorker>((resolve, reject) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const fail = (e: unknown) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(e instanceof Error ? e : new Error(typeof e === 'string' ? e : JSON.stringify(e)));
        };
        const arm = () => {
          clearTimeout(timer);
          timer = setTimeout(() => fail(new Error('timeout: the engine did not respond')), ENGINE_IDLE_MS);
        };
        arm();
        createWorker('ind', 1, {
          workerPath: `${dir}/worker.min.js`,
          corePath: dir,
          langPath: dir,
          gzip: true,
          workerBlobURL: false,
          errorHandler: fail,
          logger: (m) => {
            arm();
            if (!onProgress) return;
            const p = typeof m.progress === 'number' ? m.progress : 0;
            if (m.status === 'recognizing text') onProgress({ stage: 'read', progress: p });
            else onProgress({ stage: 'engine', progress: p });
          },
        }).then(
          (w) => {
            if (settled) { void w.terminate(); return; } // sudah dianggap gagal: jangan biarkan mesin menggantung
            settled = true;
            clearTimeout(timer);
            resolve(w);
          },
          fail,
        );
      });
      await worker.setParameters({ tessedit_pageseg_mode: '4' as never, preserve_interword_spaces: '1' });
      return worker;
    })().catch((e) => {
      workerPromise = null;
      throw new OcrError('engine', e instanceof Error ? e.message : String(e));
    });
  }
  return workerPromise;
}

/** Hentikan mesin OCR dan bebaskan memori (dipanggil saat panel ditutup atau pengguna membatalkan). */
export async function stopOcr(): Promise<void> {
  const p = workerPromise;
  workerPromise = null;
  onProgress = null;
  if (p) {
    try { await (await p).terminate(); } catch { /* sudah berhenti */ }
  }
}

export interface OcrResult { text: string; confidence: number }

export async function recognizeCanvas(canvas: HTMLCanvasElement, progress: (p: OcrProgress) => void, psm: '4' | '6' = '4'): Promise<OcrResult> {
  onProgress = progress;
  const worker = await getWorker();
  try {
    await worker.setParameters({ tessedit_pageseg_mode: psm as never });
    const r = await worker.recognize(canvas);
    return { text: r.data.text ?? '', confidence: Number.isFinite(r.data.confidence) ? r.data.confidence : 0 };
  } catch (e) {
    throw new OcrError('read', e instanceof Error ? e.message : String(e));
  } finally {
    onProgress = null;
  }
}


// ---------- Perbaikan foto: luruskan, hilangkan bayangan ----------

/** Perkirakan sudut miring (derajat, positif = searah jarum jam) lewat profil proyeksi baris: teks lurus → baris paling "tajam". */
export function estimateSkew(gray: Uint8ClampedArray, w: number, h: number): number {
  // Titik gelap relatif terhadap rata-rata lokal kasar (blok), disampel agar cepat.
  const step = Math.max(1, Math.floor(Math.max(w, h) / 700));
  const xs: number[] = [], ys: number[] = [];
  const bw = 32;
  for (let by = 0; by < h; by += bw) {
    for (let bx = 0; bx < w; bx += bw) {
      let sum = 0, n = 0;
      for (let y = by; y < Math.min(h, by + bw); y += 4) for (let x = bx; x < Math.min(w, bx + bw); x += 4) { sum += gray[y * w + x]; n++; }
      const mean = sum / Math.max(1, n);
      for (let y = by; y < Math.min(h, by + bw); y += step) {
        if (y < h * 0.03 || y > h * 0.97) continue; // tepi foto membentuk garis lurus palsu
        for (let x = bx; x < Math.min(w, bx + bw); x += step) {
          if (x < w * 0.03 || x > w * 0.97) continue;
          if (gray[y * w + x] < mean * 0.72) { xs.push(x - w / 2); ys.push(y - h / 2); }
        }
      }
    }
  }
  if (xs.length < 200) return 0;
  const bins = Math.ceil(Math.hypot(w, h)) + 2;
  const off = bins / 2;
  const hist = new Float64Array(bins);
  const score = (deg: number): number => {
    const r = (deg * Math.PI) / 180, c = Math.cos(r), sn = Math.sin(r);
    hist.fill(0);
    for (let i = 0; i < xs.length; i++) hist[Math.round(ys[i] * c - xs[i] * sn + off)]++;
    // Batasi tinggi tiap baris: satu garis panjang (tepi kertas, lipatan) tidak boleh mengalahkan banyak baris teks.
    let nz = 0, tot = 0;
    for (let i = 0; i < bins; i++) if (hist[i]) { nz++; tot += hist[i]; }
    const cap = (tot / Math.max(1, nz)) * 3;
    let sq = 0;
    for (let i = 0; i < bins; i++) { const v = Math.min(hist[i], cap); sq += v * v; }
    return sq;
  };
  let best = 0, bestS = -1;
  for (let a = -10; a <= 10; a += 1) { const v = score(a); if (v > bestS) { bestS = v; best = a; } }
  for (let a = best - 1; a <= best + 1; a += 0.25) { const v = score(a); if (v > bestS) { bestS = v; best = a; } }
  return Math.abs(best) < 0.4 ? 0 : best;
}

/** Ambang adaptif (Bradley): piksel hitam bila lebih gelap dari rata-rata sekitarnya. Bayangan dan latar rata ikut jadi putih. */
export function adaptiveThreshold(gray: Uint8ClampedArray, w: number, h: number, ratio = 0.86): Uint8ClampedArray {
  const win = Math.max(15, Math.round(w / 12) | 1);
  const half = win >> 1;
  const integral = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += gray[y * w + x];
      integral[(y + 1) * (w + 1) + x + 1] = integral[y * (w + 1) + x + 1] + row;
    }
  }
  const out = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - half), y1 = Math.min(h - 1, y + half);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - half), x1 = Math.min(w - 1, x + half);
      const cnt = (x1 - x0 + 1) * (y1 - y0 + 1);
      const sum = integral[(y1 + 1) * (w + 1) + x1 + 1] - integral[y0 * (w + 1) + x1 + 1] - integral[(y1 + 1) * (w + 1) + x0] + integral[y0 * (w + 1) + x0];
      out[y * w + x] = gray[y * w + x] * cnt < sum * ratio ? 0 : 255;
    }
  }
  return out;
}

function toCanvas(gray: Uint8ClampedArray, w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new OcrError('decode');
  const d = ctx.createImageData(w, h);
  for (let i = 0, j = 0; j < gray.length; i += 4, j++) { d.data[i] = d.data[i + 1] = d.data[i + 2] = gray[j]; d.data[i + 3] = 255; }
  ctx.putImageData(d, 0, 0);
  return c;
}

function grayOf(canvas: HTMLCanvasElement): { gray: Uint8ClampedArray; w: number; h: number } {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new OcrError('decode');
  const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const gray = new Uint8ClampedArray(canvas.width * canvas.height);
  for (let i = 0, j = 0; i < px.length; i += 4, j++) gray[j] = (px[i] * 299 + px[i + 1] * 587 + px[i + 2] * 114) / 1000;
  return { gray, w: canvas.width, h: canvas.height };
}

/** Putar kanvas (derajat) di atas latar putih; ukuran diperluas supaya tidak terpotong. */
function rotateCanvas(src: HTMLCanvasElement, deg: number): HTMLCanvasElement {
  const r = (deg * Math.PI) / 180;
  const w = Math.ceil(Math.abs(src.width * Math.cos(r)) + Math.abs(src.height * Math.sin(r)));
  const h = Math.ceil(Math.abs(src.width * Math.sin(r)) + Math.abs(src.height * Math.cos(r)));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) throw new OcrError('decode');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.translate(w / 2, h / 2);
  ctx.rotate(-r);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return c;
}

export interface ScanResult extends OcrResult { preview: string; pass: string; skew: number }

/**
 * Baca foto struk dengan beberapa percobaan dan pilih yang terbaik:
 * A) kontras diregangkan + diluruskan, mode blok seragam; B) ambang adaptif (tahan bayangan); C) mode kolom bawaan.
 * Percobaan berhenti lebih awal bila hasilnya sudah meyakinkan, supaya struk bagus tetap cepat dibaca.
 */
export async function scanReceiptImage(
  file: Blob,
  progress: (p: OcrProgress) => void,
  score: (text: string, confidence: number) => number,
): Promise<ScanResult> {
  progress({ stage: 'prepare', progress: 0 });
  const { canvas, preview } = await prepareImage(file);
  const g0 = grayOf(canvas);
  const skew = estimateSkew(g0.gray, g0.w, g0.h);
  const straight = skew ? rotateCanvas(canvas, skew) : canvas;
  const g = skew ? grayOf(straight) : g0;
  const binary = toCanvas(adaptiveThreshold(g.gray, g.w, g.h), g.w, g.h);

  const plan: Array<{ name: string; cv: HTMLCanvasElement; psm: '4' | '6' }> = [
    { name: 'A', cv: straight, psm: '6' },
    { name: 'B', cv: binary, psm: '6' },
    { name: 'C', cv: straight, psm: '4' },
  ];
  const GOOD = 7.2;
  let best: { r: OcrResult; sc: number; pass: string } | null = null;
  for (const step of plan) {
    const r = await recognizeCanvas(step.cv, progress, step.psm);
    const sc = score(r.text, r.confidence);
    if (!best || sc > best.sc) best = { r, sc, pass: step.name };
    if (best.sc >= GOOD) break;
  }
  const b = best as { r: OcrResult; sc: number; pass: string };
  return { ...b.r, preview, pass: b.pass, skew };
}
