/**
 * Тестовая среда: чистая временная база, вход по x-dev-user, бот никуда не пишет.
 * Импортировать ПЕРВЫМ в каждом тестовом файле — до любых модулей сервера (они читают env при загрузке).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), 'falcons-test-'));
process.env.DEV_AUTH = '1';
// пустые значения «занимают» переменные, чтобы .env разработчика их не подставил
for (const k of ['BOT_TOKEN', 'TEST_CHAT_ID', 'TEAM_CHAT_ID', 'ADMIN_IDS', 'GIGACHAT_CREDENTIALS', 'ANTHROPIC_API_KEY', 'AI_CHAT']) process.env[k] = '';
process.env.OWNER_ID = '1';

// всё, что бот «отправил» (без токена он пишет в консоль) — копим для проверок
const sent: string[] = [];
const log = console.log;
console.log = (...a: unknown[]) => {
  const s = a.map(String).join(' ');
  if (s.includes('[tg')) sent.push(s);
  else log(...a);
};
console.warn = () => {};
/** Сообщения бота с момента последней очистки. */
export const outbox = () => sent.slice();
export const clearOutbox = () => void (sent.length = 0);
/** Бот шлёт в очереди и с задержкой «отложенных» правок — даём ему доработать. */
export const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));

const { db } = await import('../src/db.ts');
const { buildServer } = await import('../src/app.ts');
export { db };

export type U = { id: number; first_name?: string; last_name?: string | null; roles?: string; status?: string; position?: string | null; guest_price?: number | null };
export function user(u: U) {
  db.prepare(
    `INSERT INTO users(id, first_name, last_name, roles, status, position, guest_price) VALUES(?,?,?,?,?,?,?)`,
  ).run(u.id, u.first_name ?? `U${u.id}`, u.last_name ?? null, u.roles ?? '', u.status ?? 'active', u.position ?? 'F', u.guest_price ?? null);
  return u.id;
}

/** Стандартный набор: владелец-админ 1, тренер 2, игроки 10..14, гость по Telegram 20 (30 ₾ за выход). */
export function seedTeam() {
  user({ id: 1, first_name: 'Админ', roles: 'admin' });
  user({ id: 2, first_name: 'Тренер', roles: 'coach' });
  for (const id of [10, 11, 12, 13, 14]) user({ id, first_name: `Игрок${id}` });
  user({ id: 20, first_name: 'Гость', roles: 'guest', guest_price: 30 });
}

export function event(e: { type?: 'training' | 'game'; inHours?: number; capacity?: number | null; title?: string | null; duration?: number } = {}) {
  const starts = new Date(Date.now() + (e.inHours ?? 48) * 3600e3).toISOString();
  const r = db
    .prepare('INSERT INTO events(type, title, starts_at, duration_min, capacity) VALUES(?,?,?,?,?)')
    .run(e.type ?? 'training', e.title ?? null, starts, e.duration ?? null, e.capacity ?? null);
  return Number(r.lastInsertRowid);
}

export const signup = (eventId: number, userId: number, status: 'in' | 'out' = 'in') =>
  db.prepare('INSERT INTO signups(event_id, user_id, status) VALUES(?,?,?)').run(eventId, userId, status);

export const app = await buildServer(null);
await app.ready();

/** Запрос к API от имени пользователя. Возвращает код и JSON. */
export async function call<T = any>(as: number, method: string, url: string, body?: unknown): Promise<{ code: number; json: T }> {
  const r = await app.inject({
    method: method as 'GET',
    url,
    headers: { 'x-dev-user': String(as), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    payload: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { code: r.statusCode, json: r.body ? JSON.parse(r.body) : null };
}

/** Личные сообщения пользователю (лента уведомлений дублирует всё, что бот пишет в личку). */
export const dms = (userId: number) => (db.prepare('SELECT text FROM notifications WHERE user_id = ? ORDER BY id').all(userId) as { text: string }[]).map((r) => r.text);
