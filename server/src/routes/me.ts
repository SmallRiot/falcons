import type { FastifyInstance } from 'fastify';
import { config } from '../config.ts';
import { requireActive } from '../auth.ts';
import { removeAvatar, saveAvatar, saveCover, updateProfile, type ProfileBody } from '../profile.ts';
import { guestDebts } from '../signup.ts';
import { db, hasRole, profileComplete, publicUser, rolesOf, styleOf, validBirthDate } from '../db.ts';
import { debtsOf } from '../finance.ts';
import { sharpeningDebts } from '../reminders.ts';
import { allSquads, squadIdsOf } from '../squads.ts';

/** «Был»: отметка тренера, а если её нет — записался «иду». */
export const PRESENT = `COALESCE(s.attended, s.status = 'in') = 1`;

export default async function meRoutes(app: FastifyInstance) {
  app.put<{ Body: { language: string } }>('/api/me/language', async (req, reply) => {
    const language = req.body?.language;
    if (language !== 'ru' && language !== 'en') return reply.code(400).send({ error: 'Invalid language' });
    db.prepare('UPDATE users SET language = ? WHERE id = ?').run(language, req.user.id);
    return { ok: true };
  });

  app.get('/api/me', async (req) => {
    const u = req.user;
    const base = {
      user: {
        ...publicUser(u),
        /** владелец: только ему доступно управление игрой и магазином */
        honorariaCoach: !!db.prepare('SELECT 1 FROM honoraria_months WHERE coach=? LIMIT 1').get(u.id),
        owner: u.id === config.ownerId,
        roles: rolesOf(u),
        status: u.status,
        signup_blocked: !!u.signup_blocked,
        squads: squadIdsOf(u.id),
        profile_complete: profileComplete(u),
      },
      squads: allSquads(),
    };
    if (u.status !== 'active') return base;

    const badges: Record<string, number> = {};
    if (hasRole(u, 'admin')) {
      badges.pendingUsers = (db.prepare(`SELECT COUNT(*) c FROM users WHERE status='pending'`).get() as { c: number }).c;
      badges.proofs = (db.prepare(`SELECT COUNT(*) c FROM dues WHERE status='pending'`).get() as { c: number }).c;
    }
    if (hasRole(u, 'service', 'admin')) {
      badges.sharpChecks = (
        db.prepare(`SELECT COUNT(*) c FROM sharpenings WHERE payment='pending' AND status != 'rejected'`).get() as { c: number }
      ).c;
      badges.sharpQueue = (
        db.prepare(`SELECT COUNT(*) c FROM sharpenings WHERE status IN ('new','accepted') AND payment != 'pending'`).get() as { c: number }
      ).c;
      badges.sharpenings = (
        db.prepare(`SELECT COUNT(*) c FROM sharpenings WHERE status IN ('new','accepted')`).get() as { c: number }
      ).c;
    }
    badges.unread = (db.prepare('SELECT COUNT(*) c FROM notifications WHERE user_id=? AND read=0').get(u.id) as { c: number }).c;
    if (u.id === config.ownerId)
      badges.prizes = (db.prepare(`SELECT COUNT(*) c FROM prize_orders WHERE kind='physical' AND status='new'`).get() as { c: number }).c;
    if (hasRole(u, 'admin'))
      badges.fees = (db.prepare(`SELECT COUNT(*) c FROM guest_fees WHERE status='pending'`).get() as { c: number }).c;
    const gd = guestDebts(u.id);
    const sharp = sharpeningDebts(u.id)[0];
    return { ...base, debts: debtsOf(u.id), sharpeningDebt: sharp ? { count: sharp.n, total: sharp.total } : null,
      guestDebt: gd.length ? { count: gd.length, total: gd.reduce((a, x) => a + x.amount, 0), items: gd } : null,
      guest_price: hasRole(u, 'guest') ? u.guest_price ?? 0 : null,
      badges };
  });

  app.get('/api/notifications', { preHandler: requireActive }, async (req) =>
    db.prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 50').all(req.user.id),
  );
  app.post('/api/notifications/read', { preHandler: requireActive }, async (req) => {
    db.prepare('UPDATE notifications SET read = 1 WHERE user_id = ? AND read = 0').run(req.user.id);
    return { ok: true };
  });

  app.patch<{ Body: ProfileBody }>('/api/me', { preHandler: requireActive }, async (req, reply) => {
    const err = updateProfile(req.user, req.body ?? {});
    if (err) return reply.code(400).send({ error: err });
    return { ok: true };
  });

  app.post('/api/me/photo', { preHandler: requireActive }, async (req) => ({ photo_url: await saveAvatar(req, req.user.id) }));
  /** Обложка профиля — только пока действует ачивка «Обложка профиля». */
  app.post('/api/me/cover', { preHandler: requireActive }, async (req, reply) => {
    if (!styleOf(req.user.id)?.cover) return reply.code(400).send({ error: 'Сначала возьми «Обложку профиля» в магазине ачивок' });
    return { cover_url: await saveCover(req, req.user.id) };
  });

  app.delete('/api/me/photo', { preHandler: requireActive }, async (req) => {
    removeAvatar(req.user.id);
    return { ok: true };
  });

  app.get('/api/me/stats', { preHandler: requireActive }, async (req) => {
    const uid = req.user.id;
    const now = new Date().toISOString();
    const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1)).toISOString();
    const since30 = new Date(Date.now() - 30 * 864e5).toISOString();

    const count = (sql: string, ...p: (string | number)[]) => (db.prepare(sql).get(...p) as { c: number }).c;
    const attended = (type: string, from?: string) =>
      count(
        `SELECT COUNT(*) c FROM signups s JOIN events e ON e.id = s.event_id
         WHERE s.user_id = ? AND ${PRESENT} AND e.cancelled = 0 AND e.type = ? AND e.starts_at < ? ${from ? 'AND e.starts_at >= ?' : ''}`,
        ...([uid, type, now, ...(from ? [from] : [])] as (string | number)[]),
      );
    const held30 = count(
      `SELECT COUNT(*) c FROM events WHERE type='training' AND cancelled=0 AND starts_at < ? AND starts_at >= ?`,
      now,
      since30,
    );
    const att30 = attended('training', since30);

    // серия подряд посещённых тренировок
    const recent = db
      .prepare(
        `SELECT e.id, (SELECT CASE WHEN ${PRESENT} THEN 'in' ELSE 'out' END FROM signups s WHERE s.event_id=e.id AND s.user_id=?) st
         FROM events e WHERE e.type='training' AND e.cancelled=0 AND e.starts_at < ? ORDER BY e.starts_at DESC LIMIT 50`,
      )
      .all(uid, now) as { st: string | null }[];
    let streak = 0;
    for (const r of recent) {
      if (r.st === 'in') streak++;
      else break;
    }

    const paid = (
      db.prepare(`SELECT COALESCE(SUM(amount),0) s FROM dues WHERE user_id=? AND status='paid'`).get(uid) as { s: number }
    ).s;
    const lines = db
      .prepare(
        `SELECT l.line, COUNT(*) c FROM lineups l JOIN events e ON e.id=l.event_id
         WHERE l.user_id=? AND e.cancelled=0 GROUP BY l.line ORDER BY c DESC LIMIT 1`,
      )
      .get(uid) as { line: number; c: number } | undefined;

    // посещаемость по месяцам (последние 6)
    const byMonth = db
      .prepare(
        `SELECT substr(e.starts_at,1,7) m, COUNT(*) c FROM signups s JOIN events e ON e.id=s.event_id
         WHERE s.user_id=? AND ${PRESENT} AND e.cancelled=0 AND e.starts_at < ?
         GROUP BY m ORDER BY m DESC LIMIT 6`,
      )
      .all(uid, now) as { m: string; c: number }[];

    return {
      trainingsTotal: attended('training'),
      trainingsMonth: attended('training', monthStart),
      gamesTotal: attended('game'),
      gamesMonth: attended('game', monthStart),
      attendanceRate30: held30 ? Math.round((att30 / held30) * 100) : null,
      streak,
      paidTotal: paid,
      sharpenings: count(`SELECT COUNT(*) c FROM sharpenings WHERE user_id=? AND status='done'`, uid),
      favouriteLine: lines?.line ?? null,
      byMonth: byMonth.reverse(),
    };
  });
}
