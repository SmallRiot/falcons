/** start-параметр из ссылки бота → экран приложения */
export function startRoute(p: string): string | null {
  if (/^e\d+$/.test(p)) return `/events/${p.slice(1)}`;
  if (/^honoraria-\d{4}-(0[1-9]|1[0-2])$/.test(p)) return `/manage/honoraria?month=${p.slice(10)}`;
  const map: Record<string, string> = {
    honoraria: '/manage/honoraria',
    finance: '/finance',
    'admin-finance': '/admin/finance',
    'admin-users': '/admin/users',
    'admin-fees': '/admin/fees',
    'admin-arcade': '/admin/arcade',
    profile: '/profile',
    shop: '/shop',
    events: '/events',
    service: '/service',
    sharpening: '/sharpening',
    home: '/',
  };
  return map[p] ?? null;
}
