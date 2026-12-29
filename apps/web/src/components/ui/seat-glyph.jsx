export function SeatGlyph({ type = 'NORMAL', off = false, filled = false, size = 24, className }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeDasharray={off ? '2 2' : undefined}
      className={className}
    >
      {type === 'COUPLE' ? (
        <>
          <path d="M4 12V7a2 2 0 0 1 2-2h4.5A1.5 1.5 0 0 1 12 6.5V12M12 12V6.5A1.5 1.5 0 0 1 13.5 5H18a2 2 0 0 1 2 2v5" />
          <path d="M1.5 12.75a1.25 1.25 0 0 1 2.5 0v1.75h16v-1.75a1.25 1.25 0 0 1 2.5 0v3.75a2 2 0 0 1-2 2h-17a2 2 0 0 1-2-2Z" />
          <path d="M5.5 18.5v2m13-2v2" fill="none" />
        </>
      ) : (
        <>
          <path
            d={
              type === 'VIP'
                ? 'M6 12V6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v6'
                : 'M6 12V7a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v5'
            }
          />
          <path d="M3 12.5a1.5 1.5 0 0 1 3 0v2h12v-2a1.5 1.5 0 0 1 3 0v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
          <path d="M6.5 18.5v2m11-2v2" fill="none" />
          {type === 'VIP' && (
            <path
              fill={filled ? 'var(--surface)' : 'none'}
              stroke={filled ? 'var(--surface)' : 'currentColor'}
              strokeDasharray="none"
              d="M12 6.6 12.6 7.8 13.9 8 12.95 8.95 13.2 10.25 12 9.6 10.8 10.25 11.05 8.95 10.1 8 11.4 7.8Z"
            />
          )}
        </>
      )}
    </svg>
  );
}
