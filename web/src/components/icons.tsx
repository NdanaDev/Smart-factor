// 18px stroke icons for the shell and dashboard. Decorative: text always carries the meaning.
const PATHS = {
  grid: 'M3 3h5v5H3zM10 3h5v5h-5zM3 10h5v5H3zM10 10h5v5h-5z',
  list: 'M6 4.5h9M6 9h9M6 13.5h9M3 4.5h.01M3 9h.01M3 13.5h.01',
  vault: 'M2.5 3h13v11h-13zM9 6a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5M5 14v1.5M13 14v1.5',
  clock: 'M9 2.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13M9 5.5V9l2.5 1.5',
  flag: 'M4 16V3h9.5L11 6.5l2.5 3.5H4',
  person: 'M9 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6M3.5 15.5c.5-3 2.700-4.500 5.500-4.500s5 1.500 5.500 4.500',
  document: 'M4.5 2.5h6l3 3v10h-9zM7 8h4M7 11h4',
  bell: 'M5 12V8a4 4 0 0 1 8 0v4l1.5 1.5h-11zM7.5 15.5h3',
  banknote: 'M2 4.5h14v9H2zM9 7a2 2 0 1 0 0 4 2 2 0 0 0 0-4',
  percent: 'M4 14 14 4M5.5 4a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3M12.5 11a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3',
  check: 'm3.5 9.5 3.5 3.5 7.5-8',
  warning: 'M9 2.5 1.5 15h15zM9 7v3.5M9 12.800v.2',
  tray: 'M2.5 10.5 5 3.5h8l2.5 7v4h-13zM2.5 10.5H6l1 2h4l1-2h3.5',
  info: 'M9 2.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13M9 8.5v4M9 5.5v.2',
  logout: 'M7 3H3v12h4M11 5.5 14.5 9 11 12.500M14.5 9H7',
  arrow: 'M3 9h12M11 5l4 4-4 4',
  chevron: 'm7 4 5 5-5 5',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={PATHS[name]} />
    </svg>
  );
}
