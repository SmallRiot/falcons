import type { FastifyInstance } from 'fastify';
import { requireActive, requireRole } from '../auth.ts';
import { ANNOUNCE_DAYS, DEFAULT_LOCATION } from '../config.ts';
import { markSent } from '../reminders.ts';
import { db, hasRole, nowIso, publicUser, type UserRow } from '../db.ts';
import { notifyAddedByStaff, notifyGameMessage, notifyCoachNote, notifyEventCreated, notifyGuestFee, remindEventInChat, notifyLineupPersonal, notifyLineupPublished, refreshEventPost, renderFor } from '../telegram.ts';
import { myFee, setSignup, syncGuestFee, type EventRow } from '../signup.ts';
import { canSeeEvent, canSeeRoster, eventSquadIds, setEventSquads, squadsMap, VISIBLE_SQL } from '../squads.ts';

type EventBody = Partial<EventRow> & { notify?: boolean; squad_ids?: number[] };


const SLOTS = ['LW', 'C', 'RW', 'LD', 'RD'];
const GOALIE_SLOTS = ['G1', 'G2'];

function participants(eventId: number) {
  return db
    .prepare(
      `SELECT u.*, s.status AS signup_status, s.created_at AS signed_at
       FROM signups s JOIN users u ON u.id = s.user_id
       WHERE s.event_id = ? ORDER BY s.created_at, s.user_id`,
    )
    .all(eventId) as unknown as (UserRow & { signup_status: string; signed_at: string })[];
}

function summarize(e: EventRow, userId: number, ps = participants(e.id)) {
  const skaters = ps.filter(p => p.signup_status === 'in' && p.position !== 'G');
  const going = skaters.length;
  const out = ps.filter(p => p.signup_status === 'out').length;
  const mine = ps.find(p => p.id === userId);
  const myReserve = skaters.findIndex(p => p.id === userId) >= (e.capacity ?? Infinity);
  const avatars = skaters.slice(0, 5).map(({ id, first_name, last_name, photo_url }) => ({ id, first_name, last_name, photo_url }));
  const sq = squadsMap();
  const squads = eventSquadIds(e.id)
    .map((id) => sq.get(id))
    .filter(Boolean)
    .map((s) => ({ id: s!.id, short: s!.short, name: s!.name, color: s!.color }));
  const fee = myFee(e.id, userId);
  return {
    ...e,
    squads,
    cancelled: !!e.cancelled,
    lineup_published: !!e.lineup_published,
    going,
    out,
    my: mine?.signup_status ?? null,
    myReserve,
    avatars,
    /** гость: оплата за этот выход */
    myFee: fee ? { id: fee.id, amount: fee.amount, status: fee.status } : null,
  };
}

/** Кто подписан под сообщением: тренер — «Тренер», админ — по имени. */
const authorLabel = (u: Pick<UserRow, 'roles' | 'first_name'>) => (hasRole(u, 'coach') ? 'Тренер' : u.first_name);

function messagesOf(eventId: number) {
  return (
    db
      .prepare(
        `SELECT m.id, m.text, m.at, m.sent, u.first_name, u.roles FROM event_messages m JOIN users u ON u.id = m.by_id
         WHERE m.event_id = ? ORDER BY m.id`,
      )
      .all(eventId) as { id: number; text: string; at: string; sent: number; first_name: string; roles: string }[]
  ).map((m) => ({ id: m.id, text: m.text, at: m.at, sent: m.sent, by: authorLabel(m) }));
}

export default async function eventRoutes(app: FastifyInstance) {
  /** По умолчанию — только события моих составов; тренер и админ могут попросить все (?all=1). */
  app.get<{ Querystring: { scope?: string; all?: string } }>('/api/events', { preHandler: requireActive }, async (req) => {
    const past = req.query.scope === 'past';
    const all = req.query.all === '1' && hasRole(req.user, 'coach', 'admin');
    // событие считается «текущим» ещё 3 часа после начала
    const edge = new Date(Date.now() - 3 * 3600e3).toISOString();
    const rows = db
      .prepare(
        // отменённые в «Предстоящих» не показываем никому — только в прошедших, для истории
        `SELECT * FROM events e WHERE starts_at ${past ? '<' : '>='} ? ${past ? '' : 'AND cancelled = 0'} ${all ? '' : `AND ${VISIBLE_SQL}`}
         ORDER BY starts_at ${past ? 'DESC' : 'ASC'} LIMIT 80`,
      )
      .all(...(all ? [edge] : [edge, req.user.id])) as unknown as EventRow[];
    return rows.map((e) => {
      const sum = summarize(e, req.user.id);
      return canSeeRoster(req.user, e) ? sum : { ...sum, avatars: [] };
    });
  });

  app.get<{ Params: { id: string } }>('/api/events/:id', { preHandler: requireActive }, async (req, reply) => {
    const e = db.prepare('SELECT * FROM events WHERE id = ?').get(Number(req.params.id)) as EventRow | undefined;
    if (!e || !canSeeEvent(req.user, e.id)) return reply.code(404).send({ error: 'Событие не найдено' });
    const ps = participants(e.id);
    const going = ps.filter((p) => p.signup_status === 'in');
    const reserves = new Set(going.filter(p => p.position !== 'G').slice(e.capacity ?? Infinity).map(p => p.id));
    const canEdit = hasRole(req.user, 'coach', 'admin');
    const lineup =
      e.lineup_published || canEdit
        ? (db.prepare('SELECT user_id, team, line, slot FROM lineups WHERE event_id = ?').all(e.id) as {
            user_id: number;
            team: string;
            line: number;
            slot: string;
          }[])
        : [];
    const roster = canSeeRoster(req.user, e);
    const sum = summarize(e, req.user.id, ps);
    return {
      ...sum,
      messages: roster ? messagesOf(e.id) : [],
      // слово тренера игроки видят вместе с опубликованными пятёрками
      coach_note: e.lineup_published || canEdit ? (e.coach_note ?? null) : null,
      avatars: roster ? sum.avatars : [],
      canEdit,
      rosterHidden: !roster,
      players: roster ? going.map(p => ({ ...publicUser(p), reserve: reserves.has(p.id) })) : [],
      notGoing: roster ? ps.filter((p) => p.signup_status === 'out').map(publicUser) : [],
      lineup: roster ? lineup : [],
    };
  });

  /**
   * Создание: одно событие (starts_at) или серия (starts_at_list — выбранные в календаре дни).
   * В чат сразу уходят только события ближайших ANNOUNCE_DAYS дней, остальные бот запостит сам,
   * когда до них останется неделя, — чтобы серия на месяц вперёд не завалила чат.
   */
  app.post<{ Body: EventBody & { starts_at_list?: string[] } }>(
    '/api/events',
    { preHandler: requireRole('coach', 'admin') },
    async (req, reply) => {
      const b = req.body ?? {};
      const list = (Array.isArray(b.starts_at_list) && b.starts_at_list.length ? b.starts_at_list : [b.starts_at]).filter(Boolean) as string[];
      if (!list.length || list.some((x) => isNaN(Date.parse(x)))) return reply.code(400).send({ error: 'Укажите дату и время' });
      if (list.length > 60) return reply.code(400).send({ error: 'Не больше 60 событий за раз' });
      const type = b.type === 'game' ? 'game' : 'training';
      const ins = db.prepare(
        `INSERT INTO events(type, title, starts_at, duration_min, location, capacity, notes, created_by)
         VALUES(?,?,?,?,?,?,?,?)`,
      );
      const created: EventRow[] = [];
      for (const when of [...new Set(list)].sort()) {
        const r = ins.run(
          type,
          b.title?.trim() || null,
          new Date(when).toISOString(),
          Number(b.duration_min) || 90,
          b.location?.trim() || DEFAULT_LOCATION,
          b.capacity ? Number(b.capacity) : null,
          b.notes?.trim() || null,
          req.user.id,
        );
        const e = db.prepare('SELECT * FROM events WHERE id = ?').get(r.lastInsertRowid) as unknown as EventRow;
        // тренировки общие для всего клуба, составы указываются только у игр
        setEventSquads(e.id, type === 'game' ? (b.squad_ids ?? []).map(Number) : []);
        created.push(e);
      }
      let announced = 0;
      for (const e of created) {
        if (b.notify === false) continue;
        if (Date.parse(e.starts_at) - Date.now() <= ANNOUNCE_DAYS * 864e5) {
          void notifyEventCreated(e);
          announced++;
        } else db.prepare('UPDATE events SET announce_pending = 1 WHERE id = ?').run(e.id);
      }
      return { ...created[0], ids: created.map((e) => e.id), count: created.length, announced };
    },
  );

  app.patch<{ Params: { id: string }; Body: EventBody }>(
    '/api/events/:id',
    { preHandler: requireRole('coach', 'admin') },
    async (req, reply) => {
      const id = Number(req.params.id);
      const e = db.prepare('SELECT * FROM events WHERE id = ?').get(id) as EventRow | undefined;
      if (!e) return reply.code(404).send({ error: 'Событие не найдено' });
      const b = { ...e, ...req.body };
      db.prepare(
        `UPDATE events SET type=?, title=?, starts_at=?, duration_min=?, location=?, capacity=?, notes=?, cancelled=?,
         score_us=?, score_them=? WHERE id=?`,
      ).run(
        b.type === 'game' ? 'game' : 'training',
        b.title || null,
        new Date(b.starts_at).toISOString(),
        Number(b.duration_min) || 90,
        b.location || null,
        b.capacity ? Number(b.capacity) : null,
        b.notes || null,
        b.cancelled ? 1 : 0,
        b.score_us == null || (b.score_us as unknown) === '' ? null : Number(b.score_us),
        b.score_them == null || (b.score_them as unknown) === '' ? null : Number(b.score_them),
        id,
      );
      if (b.type !== 'game') setEventSquads(id, []);
      else if (req.body.squad_ids) setEventSquads(id, req.body.squad_ids.map(Number));
      refreshEventPost(id);
      return { ok: true };
    },
  );

  app.post<{ Params: { id: string }; Body: { status: 'in' | 'out' | null } }>(
    '/api/events/:id/signup',
    { preHandler: requireActive },
    async (req, reply) => {
      const id = Number(req.params.id);
      const e = db.prepare('SELECT * FROM events WHERE id = ?').get(id) as EventRow | undefined;
      if (!e) return reply.code(404).send({ error: 'Событие не найдено' });
      const hadFee = !!myFee(id, req.user.id);
      const err = setSignup(e, req.user, req.body?.status ?? null);
      if (err) return reply.code(400).send({ error: err });
      const fee = myFee(id, req.user.id);
      if (fee && !hadFee) void notifyGuestFee(req.user.id, e, fee.amount);
      refreshEventPost(id);
      return summarize(db.prepare('SELECT * FROM events WHERE id = ?').get(id) as unknown as EventRow, req.user.id);
    },
  );

  /** Картинка пятёрок (как уйдёт в чат) — для предпросмотра в консоли. */
  /** Админ/тренер: «Напомнить» — пост события новым сообщением в чат (не чаще раза в 10 минут). */
  app.post<{ Params: { id: string } }>('/api/events/:id/remind', { preHandler: requireRole('coach', 'admin') }, async (req, reply) => {
    const e = db.prepare('SELECT * FROM events WHERE id = ?').get(Number(req.params.id)) as EventRow | undefined;
    if (!e) return reply.code(404).send({ error: 'Событие не найдено' });
    if (e.cancelled) return reply.code(400).send({ error: 'Событие отменено' });
    if (Date.parse(e.starts_at) < Date.now()) return reply.code(400).send({ error: 'Событие уже началось' });
    const key = `remind:${e.id}`;
    const last = db.prepare('SELECT sent_at FROM notify_log WHERE key = ?').get(key) as { sent_at: string } | undefined;
    if (last && Date.now() - Date.parse(last.sent_at) < 10 * 60e3) return reply.code(429).send({ error: 'Уже напомнили — можно снова через 10 минут' });
    const ok = await remindEventInChat(e);
    if (!ok) return reply.code(400).send({ error: 'Не получилось отправить в чат — привязан ли топик (/here_trainings, /here_games)?' });
    markSent(key);
    return { ok: true };
  });

  /**
   * Отметка «кто реально был» после события (тренер/админ): все записавшиеся и отмеченные,
   * плюс кандидаты — кто мог прийти без записи (игроки и недавние гости).
   */
  app.get<{ Params: { id: string } }>('/api/events/:id/attendance', { preHandler: requireRole('coach', 'admin') }, async (req, reply) => {
    const e = db.prepare('SELECT * FROM events WHERE id = ?').get(Number(req.params.id)) as EventRow | undefined;
    if (!e) return reply.code(404).send({ error: 'Событие не найдено' });
    const rows = db
      .prepare(
        `SELECT u.*, s.status AS signup_status, s.attended FROM signups s JOIN users u ON u.id = s.user_id
         WHERE s.event_id = ? ORDER BY u.first_name, u.last_name`,
      )
      .all(e.id) as unknown as (UserRow & { signup_status: string; attended: number | null })[];
    const people = rows
      .filter((r) => r.signup_status === 'in' || r.attended != null)
      .map((r) => ({ user: publicUser(r), status: r.signup_status, attended: r.attended, present: (r.attended ?? (r.signup_status === 'in' ? 1 : 0)) === 1 }));
    const inList = new Set(people.map((p) => p.user.id));
    const candidates = (
      db
        .prepare(
          `SELECT * FROM users WHERE status = 'active' OR (status = 'guest' AND id IN (SELECT user_id FROM signups GROUP BY user_id))
           ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END, first_name, last_name`,
        )
        .all() as unknown as UserRow[]
    )
      .filter((u) => !inList.has(u.id))
      .map(publicUser);
    return { started: Date.parse(e.starts_at) <= Date.now(), people, candidates };
  });

  /**
   * Тренер/админ пишет игрокам игры в личку — когда угодно, в том числе после опубликованных пятёрок.
   * Получают все, кто идёт (записан «иду» или стоит в пятёрке).
   */
  app.post<{ Params: { id: string }; Body: { text: string } }>('/api/events/:id/message', { preHandler: requireRole('coach', 'admin') }, async (req, reply) => {
    const e = db.prepare('SELECT * FROM events WHERE id = ?').get(Number(req.params.id)) as EventRow | undefined;
    if (!e) return reply.code(404).send({ error: 'Событие не найдено' });
    if (e.type !== 'game') return reply.code(400).send({ error: 'Писать игрокам можно только по игре' });
    if (e.cancelled) return reply.code(400).send({ error: 'Игра отменена' });
    const text = String(req.body?.text ?? '').trim();
    if (!text) return reply.code(400).send({ error: 'Напиши текст' });
    if (text.length > 1000) return reply.code(400).send({ error: 'Слишком длинно — до 1000 символов' });
    const ids = (
      db
        .prepare(
          `SELECT user_id FROM signups WHERE event_id = ? AND status = 'in'
           UNION SELECT user_id FROM lineups WHERE event_id = ?`,
        )
        .all(e.id, e.id) as { user_id: number }[]
    ).map((r) => r.user_id);
    const by = authorLabel(req.user);
    for (const uid of ids) void notifyGameMessage(uid, e, by, text);
    const sent = ids.filter((id) => id > 0).length; // у гостей без Telegram отрицательные id — им не пишем
    db.prepare('INSERT INTO event_messages(event_id, by_id, text, sent) VALUES(?,?,?,?)').run(e.id, req.user.id, text, sent);
    return { ok: true, sent };
  });

  /**
   * Тренер/админ сам записывает игрока (или недавнего гостя) — до события или задним числом.
   * Долг по взносам не мешает: решение за тренером. Игроку — сообщение с «Иду / Не иду», гостю по Telegram — оплата за выход.
   */
  app.post<{ Params: { id: string }; Body: { user_id: number } }>('/api/events/:id/players', { preHandler: requireRole('coach', 'admin') }, async (req, reply) => {
    const e = db.prepare('SELECT * FROM events WHERE id = ?').get(Number(req.params.id)) as EventRow | undefined;
    if (!e) return reply.code(404).send({ error: 'Событие не найдено' });
    if (e.cancelled) return reply.code(400).send({ error: 'Событие отменено' });
    const u = db.prepare(`SELECT * FROM users WHERE id = ? AND status IN ('active', 'guest')`).get(Number(req.body?.user_id)) as UserRow | undefined;
    if (!u) return reply.code(404).send({ error: 'Игрок не найден' });
    const prev = db.prepare('SELECT status FROM signups WHERE event_id = ? AND user_id = ?').get(e.id, u.id) as { status: string } | undefined;
    if (prev?.status === 'in') return reply.code(400).send({ error: `${u.first_name} уже записан` });
    db.prepare(
      `INSERT INTO signups(event_id, user_id, status, created_at) VALUES(?,?, 'in', ?)
       ON CONFLICT(event_id,user_id) DO UPDATE SET status = 'in', created_at = excluded.created_at`,
    ).run(e.id, u.id, nowIso());
    const hadFee = !!myFee(e.id, u.id);
    syncGuestFee(e, u, 'in');
    const fee = myFee(e.id, u.id);
    if (fee && !hadFee) void notifyGuestFee(u.id, e, fee.amount);
    else if (Date.parse(e.starts_at) > Date.now()) void notifyAddedByStaff(u.id, e, req.user.first_name);
    refreshEventPost(e.id);
    return { ok: true };
  });

  /** Тренер/админ убирает человека с события (запись, место в пятёрке, неоплаченный выход гостя). */
  app.delete<{ Params: { id: string; uid: string } }>('/api/events/:id/players/:uid', { preHandler: requireRole('coach', 'admin') }, async (req) => {
    const eid = Number(req.params.id);
    const uid = Number(req.params.uid);
    db.prepare('DELETE FROM signups WHERE event_id = ? AND user_id = ?').run(eid, uid);
    db.prepare('DELETE FROM lineups WHERE event_id = ? AND user_id = ?').run(eid, uid);
    db.prepare(`DELETE FROM guest_fees WHERE event_id = ? AND user_id = ? AND status = 'unpaid'`).run(eid, uid);
    refreshEventPost(eid);
    return { ok: true };
  });

  /* ---------- гости: админ/тренер записывает человека без Telegram ---------- */

  /** Недавние гости — чтобы второй раз выбрать из списка, а не вбивать заново. */
  app.get('/api/guests', { preHandler: requireRole('coach', 'admin') }, async () =>
    (db.prepare(`SELECT * FROM users WHERE status = 'guest' ORDER BY created_at DESC LIMIT 30`).all() as unknown as UserRow[]).map(publicUser),
  );

  app.post<{ Params: { id: string }; Body: { name?: string; guest_id?: number; position?: string; club?: string } }>(
    '/api/events/:id/guests',
    { preHandler: requireRole('coach', 'admin') },
    async (req, reply) => {
      const e = db.prepare('SELECT * FROM events WHERE id = ?').get(Number(req.params.id)) as EventRow | undefined;
      if (!e) return reply.code(404).send({ error: 'Событие не найдено' });
      if (e.cancelled) return reply.code(400).send({ error: 'Событие отменено' });
      const b = req.body ?? {};
      let gid: number;
      if (b.guest_id) {
        const g = db.prepare(`SELECT id FROM users WHERE id = ? AND status = 'guest'`).get(Number(b.guest_id)) as { id: number } | undefined;
        if (!g) return reply.code(404).send({ error: 'Гость не найден' });
        gid = g.id;
      } else {
        const name = (b.name ?? '').trim().replace(/\s+/g, ' ');
        if (name.length < 2) return reply.code(400).send({ error: 'Впиши имя гостя' });
        const [first, ...rest] = name.split(' ');
        const last = rest.join(' ') || null;
        const pos = b.position && ['F', 'D', 'G'].includes(b.position) ? b.position : null;
        const same = db
          .prepare(`SELECT id FROM users WHERE status = 'guest' AND lower(first_name) = lower(?) AND COALESCE(lower(last_name), '') = COALESCE(lower(?), '')`)
          .get(first, last) as { id: number } | undefined;
        if (same) gid = same.id;
        else {
          // у гостей отрицательные id — с telegram id не пересекаются
          const min = (db.prepare('SELECT MIN(id) m FROM users').get() as { m: number | null }).m ?? 0;
          gid = Math.min(-1, min - 1);
          db.prepare(`INSERT INTO users(id, first_name, last_name, position, status) VALUES(?,?,?,?, 'guest')`).run(gid, first, last, pos);
        }
      }
      const club = (b.club ?? '').trim().slice(0, 40);
      if (club) db.prepare('UPDATE users SET club = ? WHERE id = ?').run(club, gid);
      db.prepare(
        `INSERT INTO signups(event_id, user_id, status, created_at) VALUES(?,?, 'in', ?)
         ON CONFLICT(event_id,user_id) DO UPDATE SET status='in'`,
      ).run(e.id, gid, nowIso());
      refreshEventPost(e.id);
      return { ok: true, id: gid };
    },
  );

  app.delete<{ Params: { id: string; uid: string } }>(
    '/api/events/:id/guests/:uid',
    { preHandler: requireRole('coach', 'admin') },
    async (req) => {
      const eid = Number(req.params.id);
      const uid = Number(req.params.uid);
      const g = db.prepare(`SELECT 1 FROM users WHERE id = ? AND status = 'guest'`).get(uid);
      if (g) {
        db.prepare('DELETE FROM signups WHERE event_id = ? AND user_id = ?').run(eid, uid);
        db.prepare('DELETE FROM lineups WHERE event_id = ? AND user_id = ?').run(eid, uid);
        refreshEventPost(eid);
      }
      return { ok: true };
    },
  );

  app.get<{ Params: { id: string } }>('/api/events/:id/lineup.png', { preHandler: requireRole('coach', 'admin') }, async (req, reply) => {
    const e = db.prepare('SELECT * FROM events WHERE id = ?').get(Number(req.params.id)) as EventRow | undefined;
    if (!e) return reply.code(404).send({ error: 'Событие не найдено' });
    reply.header('content-type', 'image/png').header('cache-control', 'no-store');
    return reply.send(renderFor(e));
  });

  app.put<{
    Params: { id: string };
    Body: { items: { user_id: number; team?: string; line: number; slot: string }[]; publish?: boolean; coach_note?: string | null };
  }>('/api/events/:id/lineup', { preHandler: requireRole('coach', 'admin') }, async (req, reply) => {
    const id = Number(req.params.id);
    const e = db.prepare('SELECT * FROM events WHERE id = ?').get(id) as EventRow | undefined;
    if (!e) return reply.code(404).send({ error: 'Событие не найдено' });
    const items = (req.body?.items ?? [])
      .map((i) => ({ ...i, team: i.team === 'dark' || i.team === 'light' ? i.team : '' }))
      .filter(
        (i) =>
          (i.line === 0 && GOALIE_SLOTS.includes(i.slot)) || (i.line >= 1 && i.line <= 4 && SLOTS.includes(i.slot)),
      );
    const note = req.body?.coach_note === undefined ? (e.coach_note ?? null) : String(req.body.coach_note ?? '').trim().slice(0, 600) || null;
    const noteChanged = note !== (e.coach_note ?? null);
    const seen = new Set<string>();
    const users = new Set<number>();
    for (const i of items) {
      const k = `${i.team}:${i.line}:${i.slot}`;
      if (seen.has(k) || users.has(i.user_id)) return reply.code(400).send({ error: 'Игрок или позиция повторяются' });
      seen.add(k);
      users.add(i.user_id);
    }
    // что было опубликовано раньше — чтобы при правке писать только тем, у кого что-то поменялось
    const before = e.lineup_published
      ? new Map(
          (db.prepare('SELECT user_id, team, line FROM lineups WHERE event_id = ?').all(id) as { user_id: number; team: string; line: number }[]).map(
            (r) => [r.user_id, `${r.team}:${r.line}`],
          ),
        )
      : new Map<number, string>();
    db.exec('BEGIN');
    try {
      db.prepare('DELETE FROM lineups WHERE event_id = ?').run(id);
      const ins = db.prepare('INSERT INTO lineups(event_id, user_id, team, line, slot) VALUES(?,?,?,?,?)');
      for (const i of items) ins.run(id, i.user_id, i.team, i.line, i.slot);
      if (req.body.publish) db.prepare('UPDATE events SET lineup_published = 1 WHERE id = ?').run(id);
      if (req.body.coach_note !== undefined) db.prepare('UPDATE events SET coach_note = ? WHERE id = ?').run(note, id);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    if (req.body.publish) {
      // пятёрки на игру — только в личку (в общем чате есть и не игроки состава); тренировки — и в чат
      const ev = { ...e, coach_note: note };
      if (e.type !== 'game') {
        if (!e.lineup_published) void notifyLineupPublished(ev);
        else if (noteChanged && note) void notifyCoachNote(ev);
      }
      // новое слово тренера к игре — всем в пятёрках заново, иначе только тем, у кого что-то поменялось
      const changed = items.filter((i) => (e.type === 'game' && noteChanged && note) || before.get(i.user_id) !== `${i.team}:${i.line}`);
      void notifyLineupPersonal(ev, changed);
      return { ok: true, notified: changed.length };
    }
    return { ok: true, notified: 0 };
  });
}
