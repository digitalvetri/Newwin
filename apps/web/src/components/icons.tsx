/** Thin line icons for buttons, tabs and the bar of a phone. Decorative: labels carry meaning. */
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
  bell: 'M6 9a6 6 0 0112 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9M10 20a2.2 2.2 0 004 0',
  list: 'M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01',
  right: 'M5 12h14M13 6l6 6-6 6',
  down: 'M6 9l6 6 6-6',
  calendar: 'M7 3v3M17 3v3M4 9.5h16M5 5h14a1 1 0 011 1v13a1 1 0 01-1 1H5a1 1 0 01-1-1V6a1 1 0 011-1M8 13h2M14 13h2M8 16.5h2M14 16.5h2',
  building: 'M6 21V4h9v17M15 9h4v12M3 21h18M9 8h3M9 12h3M9 16h3',
  expenses: 'M6 4h12M6 9h12M9 4c4 0 6 2 6 5s-2 5-6 5H6l8 7',
};

export function Icon({ name, className = 'size-5' }: { name: string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d={P[name] ?? P.more} />
    </svg>
  );
}

/** Filled icons: gold in the menu, coloured in the round badges of the dashboard. */
const SOLID: Record<string, string> = {
  dashboard: 'M4 3h6a1 1 0 011 1v8a1 1 0 01-1 1H4a1 1 0 01-1-1V4a1 1 0 011-1zM14 3h6a1 1 0 011 1v4a1 1 0 01-1 1h-6a1 1 0 01-1-1V4a1 1 0 011-1zM14 11h6a1 1 0 011 1v8a1 1 0 01-1 1h-6a1 1 0 01-1-1v-8a1 1 0 011-1zM4 15h6a1 1 0 011 1v4a1 1 0 01-1 1H4a1 1 0 01-1-1v-4a1 1 0 011-1z',
  verification: 'M12 2l8.5 3v6.5c0 5-3.6 8.9-8.5 10.5-4.9-1.6-8.5-5.5-8.5-10.5V5zM10.7 15.6l6-6-1.4-1.4-4.6 4.6-2-2-1.4 1.400z',
  customers: 'M12 12a4.5 4.5 0 100-9 4.5 4.5 0 000 9zM3.5 21c0-4.5 3.8-7 8.5-7s8.5 2.5 8.5 7z',
  sales: 'M3 4h2v15h16v2H3zM7 17v-5l4-4 3.5 3L20 5v12z',
  grt: 'M12 2.500L1.8 11l1.3 1.5 1.4-1.200V21H10v-6h4v6h5.500v-9.700l1.4 1.2 1.3-1.500z',
  approval: 'M9.5 19.500L3 13l2.3-2.3 4.2 4.2 9.2-9.200L21 8z',
  disbursement: 'M3 6h18a1 1 0 011 1v10a1 1 0 01-1 1H3a1 1 0 01-1-1V7a1 1 0 011-1zM12 8.500a3.5 3.5 0 100 7 3.5 3.5 0 000-7zM4.5 8.500h2v2h-2zM17.5 13.500h2v2h-2z',
  collection: 'M12 2a10 10 0 100 20 10 10 0 000-20zM8 6.500h8v1.600h-2.100c.3.4.5.9.6 1.400H16v1.600h-1.500c-.4 1.7-1.9 2.7-3.9 2.800l4.2 4.100h-2.500L8 13.700v-1.400h2.200c1.3 0 2.2-.4 2.5-1.200H8V9.500h4.700c-.3-.9-1.2-1.4-2.5-1.400H8z',
  expenses: 'M5 2l2.3 1.500L9.7 2 12 3.5 14.3 2l2.4 1.500L19 2v20l-2.3-1.5-2.4 1.5-2.3-1.500L9.7 22l-2.4-1.500L5 22zM8 8h8v1.800H8zM8 12h8v1.800H8zM8 16h5v1.800H8z',
  reports: 'M6 2h8l5 5v14a1 1 0 01-1 1H6a1 1 0 01-1-1V3a1 1 0 011-1zM8 18v-4h2v4zM11 18v-7.500h2V18zM14 18v-5.500h2V18z',
  attendance: 'M6 2h2.200v2h7.600V2H18v2h2a1 1 0 011 1v15a1 1 0 01-1 1H4a1 1 0 01-1-1V5a1 1 0 011-1h2zM5 9.500V19h14V9.500zM11 17.300l5-5-1.3-1.3-3.7 3.7-1.7-1.700L8 14.300z',
  salary: 'M4 5h14a1 1 0 011 1v2H5.500a.7.7 0 000 1.400H20a1 1 0 011 1V19a1 1 0 01-1 1H4a1 1 0 01-1-1V6a1 1 0 011-1zM16.5 13.200a1.6 1.6 0 100 3.2 1.6 1.6 0 000-3.200z',
  settings: 'M10.1 4.9L10.4 1.7L13.6 1.7L13.9 4.9L15.7 5.6L18.1 3.6L20.4 5.9L18.4 8.3L19.1 10.1L22.3 10.4L22.3 13.6L19.1 13.9L18.4 15.7L20.4 18.1L18.1 20.4L15.7 18.4L13.9 19.1L13.6 22.3L10.4 22.3L10.1 19.1L8.3 18.4L5.9 20.4L3.6 18.1L5.6 15.7L4.9 13.9L1.7 13.6L1.7 10.4L4.9 10.1L5.6 8.3L3.6 5.9L5.9 3.6L8.3 5.6zM12 8.5a3.5 3.5 0 100 7 3.5 3.5 0 000-7z',
  people: 'M12 11.500a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM5 10.500a2.5 2.5 0 100-5 2.5 2.5 0 000 5zM19 10.500a2.5 2.5 0 100-5 2.5 2.5 0 000 5zM6.5 19.500v-1.700c0-2.8 2.4-4.8 5.5-4.800s5.5 2 5.5 4.800v1.700zM1 17.500c0-3 1.6-5.5 4-5.5.7 0 1.4.2 2 .5-1.3 1.2-2 2.9-2 5zM23 17.500c0-3-1.6-5.5-4-5.5-.7 0-1.4.2-2 .5 1.3 1.2 2 2.9 2 5z',
  done: 'M12 2a10 10 0 100 20 10 10 0 000-20zM10.6 16.700l7-7-1.7-1.7-5.3 5.3-2.5-2.5-1.7 1.700z',
  savings: 'M11 6C6.6 6 3.5 8.5 3.5 12c0 2 1 3.8 2.7 4.900V20h3v-1.700c1.2.2 2.4.2 3.6 0V20h3v-3c.9-.6 1.6-1.4 2.1-2.300h2.600v-4.500h-2.200c-.3-.7-.8-1.3-1.3-1.900V5.200c-1.4.1-2.5.6-3.2 1.300C13 6.2 12 6 11 6zM15 10.300a1 1 0 100 2 1 1 0 000-2zM8.5 8.300h4v1.300h-4zM10.5 1a2.2 2.2 0 100 4.4 2.2 2.2 0 000-4.400z',
  trophy: 'M7 3h10v2h4v2.500c0 2.7-1.9 4.6-4.4 4.9-.8 1.4-2 2.3-3.6 2.600v3h3v2.500H8V18h3v-3c-1.6-.3-2.8-1.2-3.6-2.600C4.9 12.1 3 10.2 3 7.500V5h4zM5 7v.5c0 1.4.7 2.3 2.1 2.700C7 9.5 7 8.5 7 7zM19 7h-2c0 1.5 0 2.5-.1 3.2 1.4-.4 2.1-1.3 2.1-2.700z',
  coins: 'M12 3c4.7 0 8 1.3 8 3.200S16.7 9.4 12 9.4 4 8.1 4 6.2 7.3 3 12 3zM4 9c1.5 1.4 4.5 2.2 8 2.200s6.5-.8 8-2.200v2c0 1.9-3.3 3.2-8 3.200S4 12.9 4 11zM4 13.800c1.5 1.4 4.5 2.2 8 2.200s6.5-.8 8-2.200v3.500c0 1.9-3.3 3.2-8 3.200s-8-1.3-8-3.200z',
  gift: 'M3 8h8v4H3zM13 8h8v4h-8zM4 13.500h7V21H5a1 1 0 01-1-1zM13 13.500h7V20a1 1 0 01-1 1h-6zM12 7C9 7 6.5 6.5 6.5 4.500c0-1.3 1-2.2 2.2-2.2 1.6 0 2.7 1.7 3.3 3.3.6-1.6 1.7-3.3 3.3-3.3 1.2 0 2.2.9 2.2 2.200C17.5 6.5 15 7 12 7z',
  document: 'M6 2h8l5 5v14a1 1 0 01-1 1H6a1 1 0 01-1-1V3a1 1 0 011-1zM8 9h5v1.800H8zM8 13h8v1.800H8zM8 17h8v1.800H8z',
  alert: 'M12 2a10 10 0 100 20 10 10 0 000-20zM10.8 6.500h2.400V14h-2.400zM12 15.800a1.4 1.4 0 100 2.8 1.4 1.4 0 000-2.800z',
  crown: 'M3 18L1.8 7.500l5.4 3.700L12 4l4.8 7.2 5.4-3.700L21 18zM3.5 19.500h17v2h-17z',
};

/** `gold` paints with the gold gradient that <GoldPaint> puts on the page once. */
export function SolidIcon({ name, gold, className = 'size-5' }: { name: string; gold?: boolean; className?: string }) {
  return <svg viewBox="0 0 24 24" fill={gold ? 'url(#nw-gold)' : 'currentColor'} fillRule="evenodd" className={className} aria-hidden><path d={SOLID[name]} /></svg>;
}

export function GoldPaint() {
  return (
    <svg width="0" height="0" className="absolute" aria-hidden>
      <linearGradient id="nw-gold" x1="0" y1="0" x2="0.4" y2="1"><stop offset="0" stopColor="#fff0bd" /><stop offset="0.45" stopColor="#f0c462" /><stop offset="1" stopColor="#c98a2b" /></linearGradient>
    </svg>
  );
}
