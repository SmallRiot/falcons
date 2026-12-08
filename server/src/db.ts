import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { config } from './config.ts';

export const db = new DatabaseSync(path.join(config.dataDir, 'falcons.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id              INTEGER PRIMARY KEY,           -- telegram id
  first_name      TEXT NOT NULL DEFAULT '',
  last_name       TEXT,
  username        TEXT,
  photo_url       TEXT,
  number          INTEGER,
  position        TEXT,                          -- F | D | G
  birth_date      TEXT,                          -- YYYY-MM-DD
  roles           TEXT NOT NULL DEFAULT '',      -- admin,coach,service
  status          TEXT NOT NULL DEFAULT 'pending', -- pending | active | rejected
  signup_blocked  INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- составы клуба (например, одна команда первого дивизиона и две второго)
CREATE TABLE IF NOT EXISTS squads (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  name     TEXT NOT NULL,
  short    TEXT NOT NULL,                        -- метка в таблицах: «Д1», «Про»…
  color    TEXT NOT NULL DEFAULT '#2b88cf',
  division INTEGER,
  sort     INTEGER NOT NULL DEFAULT 0
);

-- игрок может быть сразу в нескольких составах
CREATE TABLE IF NOT EXISTS user_squads (
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  squad_id INTEGER NOT NULL REFERENCES squads(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, squad_id)
);

CREATE TABLE IF NOT EXISTS events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  type         TEXT NOT NULL,                    -- training | game
  title        TEXT,
  starts_at    TEXT NOT NULL,                    -- ISO UTC
  duration_min INTEGER,
  location     TEXT,
  capacity     INTEGER,
  notes        TEXT,
  cancelled    INTEGER NOT NULL DEFAULT 0,
  lineup_published INTEGER NOT NULL DEFAULT 0,
  tg_message_id INTEGER,                         -- пост в командном чате (обновляем счётчик)
  score_us     INTEGER,                          -- счёт игры
  score_them   INTEGER,
  created_by   INTEGER,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- для каких составов событие; нет строк = для всего клуба
CREATE TABLE IF NOT EXISTS event_squads (
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  squad_id INTEGER NOT NULL REFERENCES squads(id) ON DELETE CASCADE,
  PRIMARY KEY (event_id, squad_id)
);

CREATE TABLE IF NOT EXISTS signups (
  event_id   INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status     TEXT NOT NULL,                      -- in | out
  attended   INTEGER,                            -- факт от тренера: 1 был, 0 не был, NULL = как записался
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (event_id, user_id)
);

CREATE TABLE IF NOT EXISTS lineups (
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  team     TEXT NOT NULL DEFAULT '',             -- '' одна команда | dark | light
  line     INTEGER NOT NULL,                     -- 0 = вратари, 1..4 пятёрки
  slot     TEXT NOT NULL,                        -- LW C RW LD RD G1 G2
  PRIMARY KEY (event_id, user_id),
  UNIQUE (event_id, team, line, slot)
);

CREATE TABLE IF NOT EXISTS periods (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  month           TEXT NOT NULL UNIQUE,          -- YYYY-MM
  budget          REAL NOT NULL,
  partial_ratio   REAL NOT NULL DEFAULT 0.7,
  donation_amount REAL NOT NULL DEFAULT 100,
  locked          INTEGER NOT NULL DEFAULT 0,    -- 1 = сбор начат: суммы зафиксированы, неоплата = долг
  locked_full     REAL,                          -- ставки на момент старта сбора
  locked_partial  REAL,
  tg_message_id   INTEGER,                       -- пост опроса в командном чате
  due_date        TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS dues (
  period_id     INTEGER NOT NULL REFERENCES periods(id) ON DELETE CASCADE,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan          TEXT,                            -- full | partial | donation | exempt
  amount        REAL,                            -- фиксируется при locked
  custom_amount REAL,                            -- ручная сумма от админа
  status        TEXT NOT NULL DEFAULT 'unpaid',  -- unpaid | pending | paid | rejected
  proof         TEXT,
  comment       TEXT,
  submitted_at  TEXT,
  reviewed_by   INTEGER,
  reviewed_at   TEXT,
  PRIMARY KEY (period_id, user_id)
);

CREATE TABLE IF NOT EXISTS sharpenings (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  note        TEXT,
  proof       TEXT,
  price       REAL NOT NULL,
  status      TEXT NOT NULL DEFAULT 'new',       -- new | accepted | done | rejected
  payment     TEXT NOT NULL DEFAULT 'pending',   -- unpaid (долг) | pending (скрин на проверке) | paid
  comment     TEXT,
  handled_by  INTEGER,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT
);

CREATE TABLE IF NOT EXISTS accounts (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  bank     TEXT NOT NULL,                        -- TBC | BOG | Liberty | ...
  holder   TEXT NOT NULL,
  iban     TEXT NOT NULL,
  purpose  TEXT NOT NULL DEFAULT 'dues',         -- dues | sharpening
  pay_url  TEXT,                                 -- платёжная ссылка/QR-страница банка, если есть
  note     TEXT,
  sort     INTEGER NOT NULL DEFAULT 0
);

-- лента уведомлений в приложении (дублирует личные сообщения бота)
CREATE TABLE IF NOT EXISTS notifications (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text       TEXT NOT NULL,
  link       TEXT,                               -- start-параметр экрана
  read       INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, id);

-- когда последний раз напоминали (ключ вида debt:dues:42)
CREATE TABLE IF NOT EXISTS notify_log (
  key     TEXT PRIMARY KEY,
  sent_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);

/** Миграции для уже существующей базы: добавляем колонки, которых нет (CREATE TABLE IF NOT EXISTS их не добавит). */
function addColumn(table: string, column: string, def: string) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
}
// Раньше у каждого события было задано число минут. Сохраняем эти значения,
// меняя только колонку, чтобы ссылки на события и записи игроков остались в силе.
const durationColumn = db.prepare("SELECT [notnull] AS required FROM pragma_table_info('events') WHERE name = 'duration_min'").get();
if (durationColumn?.required) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      ALTER TABLE events ADD COLUMN optional_duration_min INTEGER;
      UPDATE events SET optional_duration_min = duration_min;
      ALTER TABLE events DROP COLUMN duration_min;
      ALTER TABLE events RENAME COLUMN optional_duration_min TO duration_min;
      COMMIT;
    `);
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
addColumn('users', 'language', "TEXT CHECK(language IN ('ru','en'))");
addColumn('users', 'birth_date', 'TEXT');
addColumn('users', 'cover_url', 'TEXT'); // обложка профиля (ачивка)
// бот опубликует событие, когда подойдёт время анонса
addColumn('events', 'announce_pending', 'INTEGER NOT NULL DEFAULT 0');
addColumn('periods', 'tg_message_id', 'INTEGER');
addColumn('periods', 'locked_full', 'REAL');
addColumn('periods', 'locked_partial', 'REAL');
addColumn('events', 'tg_message_id', 'INTEGER');
addColumn('events', 'score_us', 'INTEGER');
addColumn('events', 'score_them', 'INTEGER');
addColumn('signups', 'attended', 'INTEGER');
addColumn('sharpenings', 'payment', "TEXT NOT NULL DEFAULT 'pending'");
addColumn('lineups', 'team', "TEXT NOT NULL DEFAULT ''");
// нейронка в группе: короткий журнал сообщений группы (только текст, 3 дня),
// её посты и оценки «смешно / норм / мимо» — для статистики нейронок
db.exec(`
CREATE TABLE IF NOT EXISTS chat_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id    TEXT NOT NULL,
  thread_id  INTEGER,
  user_id    INTEGER,
  name       TEXT NOT NULL,
  text       TEXT NOT NULL,
  at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_log_at ON chat_log(at);
CREATE TABLE IF NOT EXISTS ai_posts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  provider    TEXT NOT NULL,                       -- gigachat | claude | template
  model       TEXT,
  kind        TEXT NOT NULL,                       -- shout | daily
  user_id     INTEGER,
  text        TEXT NOT NULL,
  context_n   INTEGER NOT NULL DEFAULT 0,          -- сколько сообщений чата видела модель
  chat_id     TEXT,
  message_id  INTEGER,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS ai_ratings (
  post_id  INTEGER NOT NULL REFERENCES ai_posts(id) ON DELETE CASCADE,
  user_id  INTEGER NOT NULL,
  score    INTEGER NOT NULL,                        -- 3 огонь, 2 норм, 1 мимо
  at       TEXT NOT NULL,
  PRIMARY KEY (post_id, user_id)
);`);
// заказы из магазина «Ледового дропа»: физические призы выдаёт админ, заточка — ваучер,
// оформление ника/аватарки действует до expires_at, «респект» — разовый пост бота
db.exec(`
CREATE TABLE IF NOT EXISTS prize_orders (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item        TEXT NOT NULL,
  title       TEXT NOT NULL,
  kind        TEXT NOT NULL,                       -- physical | voucher | cosmetic | shout
  price       REAL NOT NULL,
  option      TEXT,
  status      TEXT NOT NULL,                       -- new | issued | active | used | done | cancelled
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at  TEXT,
  done_at     TEXT
);`);
addColumn('prize_orders', 'proof', 'TEXT');
addColumn('prize_orders', 'currency', "TEXT NOT NULL DEFAULT 'pts'");
// начисления очков владельцем (журнал)
db.exec(`
CREATE TABLE IF NOT EXISTS point_grants (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  by_id    INTEGER NOT NULL,
  points   REAL NOT NULL,
  note     TEXT,
  at       TEXT NOT NULL
);`);
// роль «гость»: цена за выход на лёд и оплаты за каждое событие
addColumn('users', 'guest_price', 'REAL');
db.exec(`
CREATE TABLE IF NOT EXISTS guest_fees (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id   INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount     REAL NOT NULL,
  status     TEXT NOT NULL DEFAULT 'unpaid',      -- unpaid | pending | paid
  proof      TEXT,
  comment    TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT,
  UNIQUE (event_id, user_id)
);`);

// журнал чата хранится всегда: id сообщения нужен, чтобы бот отвечал реплаем
addColumn('chat_log', 'message_id', 'INTEGER');
db.exec(`
CREATE INDEX IF NOT EXISTS chat_log_user ON chat_log(user_id, id);
-- бот-тролль: куплен на неделю за деньги, подкалывает одного человека по досье покупателя
CREATE TABLE IF NOT EXISTS trolls (
  order_id   INTEGER PRIMARY KEY REFERENCES prize_orders(id) ON DELETE CASCADE,
  target_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dossier    TEXT NOT NULL,
  anon       INTEGER NOT NULL DEFAULT 0,
  last_at    TEXT                                  -- последняя подколка
);
-- память бота: полезные факты из чата, раз в сутки их вытаскивает GigaChat
CREATE TABLE IF NOT EXISTS ai_facts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  fact        TEXT NOT NULL,
  source      TEXT,                                -- кто сказал
  said_at     TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);`);

// гость может быть из другой команды — её название показываем тегом в пятёрках и списках
addColumn('users', 'club', 'TEXT');

// значки у ника (как «</> DEV»): выдаёт только владелец — на срок или навсегда (expires_at NULL)
db.exec(`
CREATE TABLE IF NOT EXISTS user_badges (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  badge       TEXT NOT NULL,
  expires_at  TEXT,
  by_id       INTEGER NOT NULL,
  at          TEXT NOT NULL,
  UNIQUE (user_id, badge)
);`);

// слово тренера к пятёркам: игра — в личку вместе со схемой, тренировка — в общий чат
addColumn('events', 'coach_note', 'TEXT');
// освобождён от взносов навсегда (вратари, тренер): в каждом новом месяце сразу «Освобождён»
addColumn('users', 'dues_exempt', 'INTEGER NOT NULL DEFAULT 0');
// калькулятор бюджета месяца (дни, лёд, заливка, тренер, вратари) и итоговые ставки руками
addColumn('periods', 'plan_json', 'TEXT');
addColumn('periods', 'manual_full', 'REAL');
addColumn('periods', 'manual_partial', 'REAL');

// тренер пишет игрокам игры в личку в любой момент (после пятёрок тоже); история видна в карточке игры
db.exec(`
CREATE TABLE IF NOT EXISTS event_messages (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id  INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  by_id     INTEGER NOT NULL,
  text      TEXT NOT NULL,
  sent      INTEGER NOT NULL DEFAULT 0,
  at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);`);

export const nowIso = () => new Date().toISOString();

export function getSetting(key: string, fallback: string): string {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? fallback;
}
export function setSetting(key: string, value: string) {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value);
}

/** guest — платит за каждый выход на лёд (users.guest_price), во взносах не участвует */
db.exec(`
CREATE TABLE IF NOT EXISTS honoraria_months (
  month TEXT PRIMARY KEY, coach INTEGER REFERENCES users(id), coach_rate INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS honoraria_goalies (
  month TEXT NOT NULL REFERENCES honoraria_months(month), user_id INTEGER NOT NULL REFERENCES users(id),
  PRIMARY KEY(month, user_id)
);
CREATE TABLE IF NOT EXISTS honoraria_game_goalies (
  event_id INTEGER PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS honoraria_payments (
  id INTEGER PRIMARY KEY, month TEXT NOT NULL REFERENCES honoraria_months(month), user_id INTEGER NOT NULL REFERENCES users(id),
  amount INTEGER NOT NULL CHECK(amount > 0), proof TEXT, request_key TEXT UNIQUE NOT NULL, paid_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS honoraria_payee ON honoraria_payments(month,user_id);
`);

export type Role = 'admin' | 'coach' | 'service' | 'guest';
export interface UserRow {
  id: number;
  first_name: string;
  last_name: string | null;
  username: string | null;
  photo_url: string | null;
  number: number | null;
  position: string | null;
  birth_date: string | null;
  roles: string;
  status: 'pending' | 'active' | 'rejected' | 'guest';
  guest_price?: number | null;
  club?: string | null;
  cover_url?: string | null;
  signup_blocked: number;
  dues_exempt?: number;
  created_at: string;
}

export const rolesOf = (u: Pick<UserRow, 'roles'>): Role[] => u.roles.split(',').filter(Boolean) as Role[];
export const hasRole = (u: Pick<UserRow, 'roles'>, ...r: Role[]) => rolesOf(u).some((x) => r.includes(x));
export const displayName = (u: Pick<UserRow, 'first_name' | 'last_name'>) =>
  [u.first_name, u.last_name].filter(Boolean).join(' ');

/** Оформление из магазина: цветной/огненный ник, эмодзи, золотая рамка (кэш на минуту). */
export type NickStyle = { color?: string; fire?: boolean; grad?: string; emoji?: string; frame?: string; dev?: boolean; cover?: boolean; badges?: string[] };
let styleCache: { at: number; map: Map<number, NickStyle> } | null = null;
export const resetStyleCache = () => void (styleCache = null);
export function styleOf(userId: number): NickStyle | null {
  if (!styleCache || Date.now() - styleCache.at > 60_000) {
    const map = new Map<number, NickStyle>();
    const rows = db
      .prepare(`SELECT user_id, item, option FROM prize_orders WHERE kind = 'cosmetic' AND status = 'active' AND expires_at > ? ORDER BY id`)
      .all(new Date().toISOString()) as { user_id: number; item: string; option: string | null }[];
    for (const r of rows) {
      const st = map.get(r.user_id) ?? {};
      // текст ника: что куплено последним, то и горит
      if (r.item === 'nick-color' && r.option) Object.assign(st, { color: r.option, fire: undefined, grad: undefined });
      if (r.item === 'nick-fire') Object.assign(st, { fire: true, color: undefined, grad: undefined });
      if (r.item === 'nick-grad' && r.option) Object.assign(st, { grad: r.option, color: undefined, fire: undefined });
      if (r.item === 'nick-emoji' && r.option) st.emoji = r.option;
      if (r.item === 'avatar-frame') st.frame = 'gold';
      if (r.item.startsWith('frame-') && r.option) st.frame = r.option;
      if (r.item === 'profile-cover') st.cover = true;
      map.set(r.user_id, st);
    }
    const badges = db
      .prepare('SELECT user_id, badge FROM user_badges WHERE expires_at IS NULL OR expires_at > ? ORDER BY id')
      .all(new Date().toISOString()) as { user_id: number; badge: string }[];
    for (const b of badges) {
      const st = map.get(b.user_id) ?? {};
      st.badges = [...(st.badges ?? []), b.badge];
      map.set(b.user_id, st);
    }
    styleCache = { at: Date.now(), map };
  }
  const st = styleCache.map.get(userId) ?? null;
  // владелец — разработчик приложения: значок </> DEV у ника и рамка у аватарки
  if (userId === config.ownerId) return { ...(st ?? {}), dev: true };
  return st;
}

export function publicUser(u: UserRow) {
  const style = styleOf(u.id);
  return {
    style,
    /** обложка профиля — только пока действует ачивка */
    cover_url: style?.cover ? (u.cover_url ?? null) : null,
    id: u.id,
    name: displayName(u),
    first_name: u.first_name,
    last_name: u.last_name,
    username: u.username,
    photo_url: u.photo_url,
    number: u.number,
    position: u.position,
    birth_date: u.birth_date ?? null,
    /** гость без Telegram, записанный админом/тренером на событие */
    guest: u.status === 'guest',
    /** теги: составы клуба и (для гостей) их команда — чтобы в пятёрках сразу видеть, кто откуда */
    tags: tagsOf(u),
  };
}

export type UserTag = { label: string; color: string; guest?: boolean };
export const GUEST_COLOR = '#8a63d2';
export function tagsOf(u: Pick<UserRow, 'id' | 'status' | 'roles'> & { club?: string | null }): UserTag[] {
  const sq = db
    .prepare('SELECT s.short, s.color FROM user_squads us JOIN squads s ON s.id = us.squad_id WHERE us.user_id = ? ORDER BY s.sort, s.id')
    .all(u.id) as { short: string; color: string }[];
  const tags: UserTag[] = sq.map((s) => ({ label: s.short, color: s.color }));
  const isGuest = u.status === 'guest' || (u.roles ?? '').split(',').includes('guest');
  if (isGuest) tags.push({ label: u.club?.trim() ? u.club.trim() : 'Гость', color: GUEST_COLOR, guest: true });
  return tags;
}

/** Профиль заполнен: имя, фамилия и дата рождения. Иначе после одобрения просим заполнить. */
export const profileComplete = (u: Pick<UserRow, 'first_name' | 'last_name' | 'birth_date'>) =>
  !!u.first_name?.trim() && !!u.last_name?.trim() && !!u.birth_date;

/** YYYY-MM-DD, реальная дата, возраст 5–90 лет. */
export function validBirthDate(s: unknown): string | null {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  if (isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return null;
  const age = (Date.now() - d.getTime()) / (365.25 * 864e5);
  return age >= 5 && age <= 90 ? s : null;
}
