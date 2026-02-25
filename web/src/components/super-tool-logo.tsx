export function SuperToolLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden="true" focusable="false">
      <rect x="8" y="8" width="48" height="48" rx="13" fill="none" stroke="currentColor" strokeWidth="4.5" />
      <path
        d="M23 23h18a6 6 0 1 1 0 12H31a6 6 0 1 0 0 12h10"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="4.5"
      />
    </svg>
  );
}
