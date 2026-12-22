/** What the user may not see or do; `label` says it where no text does. */
export const LockIcon = ({ label }: { label?: string }) => (
  <svg className="ico sm" viewBox="0 0 16 16" role={label && "img"} aria-label={label} aria-hidden={!label || undefined}>
    <rect x="3.2" y="7" width="9.6" height="6.8" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
    <path d="M5.4 7V5.2a2.6 2.6 0 0 1 5.2 0V7" fill="none" stroke="currentColor" strokeWidth="1.4" />
  </svg>
);
