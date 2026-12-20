import { useId } from 'react';

/**
 * Logo Secukupnya.fund: koin yang terisi sampai batas "cukup".
 * `animate` menaikkan isi koin sekali saat dimuat (dimatikan otomatis oleh prefers-reduced-motion lewat CSS).
 */
export function Logo({ size = 32, animate = false, className = '' }: { size?: number; animate?: boolean; className?: string }) {
  const id = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" role="img" aria-label="Secukupnya.fund" className={className}>
      <defs><clipPath id={id}><circle cx="32" cy="32" r="14.5" /></clipPath></defs>
      <rect width="64" height="64" rx="15" fill="#14160F" />
      <circle cx="32" cy="32" r="18.5" fill="none" stroke="#C8F060" strokeWidth="3.5" />
      <g clipPath={`url(#${id})`}>
        <path className={animate ? 'logo-fill' : undefined} d="M14 30c6-3.2 10.5 3.2 18 0s12-3.2 18 0V50H14z" fill="#C8F060" />
      </g>
    </svg>
  );
}
