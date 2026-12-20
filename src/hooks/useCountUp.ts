import { useEffect, useRef, useState } from 'react';

const last = new Map<string, number>();
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Angka yang naik halus ke `target`. Mulai dari nilai terakhir yang tampil untuk `id` (0 saat pertama kali dimuat),
 * jadi berpindah halaman lalu kembali tidak memutar ulang animasi. Tanpa animasi kalau gerak dikurangi atau tab tersembunyi.
 */
export function useCountUp(id: string, target: number, ms = 700): number {
  const [value, setValue] = useState(() => (reduced() ? target : (last.get(id) ?? 0)));
  const raf = useRef(0);
  useEffect(() => {
    const from = last.get(id) ?? (reduced() ? target : 0);
    if (reduced() || document.hidden || from === target) { last.set(id, target); setValue(target); return; }
    const t0 = performance.now();
    const tick = (now: number) => {
      const k = Math.min(1, (now - t0) / ms);
      const v = Math.round(from + (target - from) * (1 - Math.pow(1 - k, 3)));
      last.set(id, v); setValue(v);
      if (k < 1) raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
  }, [id, target, ms]);
  return value;
}
