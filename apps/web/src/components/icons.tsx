/** Minimal stroke icons for the collapsed sidebar and bottom bar. Decorative: labels carry meaning. */
const P: Record<string, string> = {
  dashboard: 'M4 13h6V4H4zM14 20h6v-9h-6zM4 20h6v-4H4zM14 8h6V4h-6z',
  verification: 'M9 12l2 2 4-4M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
  customers: 'M16 19v-1a4 4 0 00-4-4H7a4 4 0 00-4 4v1M9.5 10a3 3 0 100-6 3 3 0 000 6M21 19v-1a4 4 0 00-3-3.9M16 4.1a3 3 0 010 5.8',
  sales: 'M4 19V5M4 19h16M8 15l4-4 3 3 5-6',
  grt: 'M3 10l9-6 9 6M5 9v11h14V9M9 20v-6h6v6',
  approval: 'M5 12l4 4L19 6',
  disbursement: 'M3 7h18v10H3zM12 14a2 2 0 100-4 2 2 0 000 4',
  collection: 'M12 3v18M17 7H9.5a2.5 2.5 0 000 5h5a2.5 2.5 0 010 5H6',
  overdue: 'M12 8v5l3 2M12 21a9 9 0 100-18 9 9 0 000 18',
  reports: 'M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h6',
  settings: 'M12 15a3 3 0 100-6 3 3 0 000 6M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-2.9 1.2V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-2.9-1.2l-.1.1a2 2 0 11-2.8-2.8l.1-.1A1.7 1.7 0 003 15.1H3a2 2 0 110-4h.1a1.7 1.7 0 001.2-2.9l-.1-.1a2 2 0 112.8-2.8l.1.1A1.7 1.7 0 0010 4.2V4a2 2 0 114 0v.1a1.7 1.7 0 002.9 1.2l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 001.2 2.9H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z',
  profile: 'M12 12a4 4 0 100-8 4 4 0 000 8M4 21a8 8 0 0116 0',
  home: 'M3 11l9-8 9 8M5 10v10h14V10',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  menu: 'M4 6h16M4 12h16M4 18h16',
  close: 'M6 6l12 12M18 6L6 18',
  search: 'M11 18a7 7 0 100-14 7 7 0 000 14M21 21l-4.3-4.3',
  arrow: 'M7 17L17 7M8 7h9v9',
  check: 'M5 12l4 4L19 6',
  chevron: 'M9 6l6 6-6 6',
  attendance: 'M7 3v3M17 3v3M4 9h16M5 5h14a1 1 0 011 1v13a1 1 0 01-1 1H5a1 1 0 01-1-1V6a1 1 0 011-1M9 14l2 2 4-4',
  salary: 'M3 7h18v11H3zM12 15a2.5 2.5 0 100-5 2.5 2.5 0 000 5M6.5 10v5M17.5 10v5',
  camera: 'M4 8h3l2-3h6l2 3h3v11H4zM12 16.5a3.5 3.5 0 100-7 3.5 3.5 0 000 7',
  pin: 'M12 21s7-6 7-11.5a7 7 0 10-14 0C5 15 12 21 12 21M12 12a2.5 2.5 0 100-5 2.5 2.5 0 000 5',
  expenses: 'M6 4h12M6 9h12M9 4c4 0 6 2 6 5s-2 5-6 5H6l8 7',
};

export function Icon({ name, className = 'size-5' }: { name: string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d={P[name] ?? P.more} />
    </svg>
  );
}
