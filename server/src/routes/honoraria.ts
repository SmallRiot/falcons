import type { FastifyInstance } from 'fastify';
import { unlinkSync } from 'node:fs';
import path from 'node:path';
import { canManageHonoraria, requireActive, requireHonorariaManager } from '../auth.ts';
import { uploadsDir } from '../config.ts';
import { db, nowIso } from '../db.ts';
import { ledger, settingsFor, type Recipients } from '../honoraria.ts';
import { readUpload } from '../uploads.ts';
import { dm } from '../telegram.ts';

const validMonth = {
  params: { type: 'object', required: ['month'], properties: { month: { type: 'string', pattern: '^[0-9]{4}-(0[1-9]|1[0-2])$' } } },
};
type Params = { month: string };
const base = '/api/honoraria/:month';

export default async function honorariaRoutes(app: FastifyInstance) {
  const manage = { preHandler: requireHonorariaManager, schema: validMonth };
  app.get<{ Params: Params }>(base, { preHandler: requireActive, schema: validMonth }, (req, reply) => {
    const { month } = req.params;
    const settings = settingsFor(month);
    if (!canManageHonoraria(req.user)) {
      if (!db.prepare('SELECT 1 FROM honoraria_months WHERE coach=? LIMIT 1').get(req.user.id))
        return reply.code(403).send({ error: 'Нет доступа' });
      return { rows: ledger(month, settings, req.user.id).rows };
    }
    const candidates = db
      .prepare(
        `SELECT id,first_name,last_name,position,roles,status FROM users
      WHERE status IN ('active','guest') ORDER BY last_name,first_name`,
      )
      .all();
    const prev = db.prepare('SELECT month FROM honoraria_months WHERE month<? ORDER BY month DESC LIMIT 1').get(month);
    return { ...ledger(month, settings), settings, candidates, previous: prev ? settingsFor(String(prev.month)) : null };
  });

  app.put<{ Params: Params; Body: Recipients }>(base + '/recipients', manage, (req, reply) => {
    const { month } = req.params;
    const { coach, coachRate, goalies } = req.body ?? {};
    if (
      !Number.isSafeInteger(coachRate) ||
      coachRate < 0 ||
      coachRate > 100000 ||
      !Array.isArray(goalies) ||
      new Set(goalies).size !== goalies.length ||
      goalies.some((id) => !Number.isSafeInteger(id) || id === coach)
    )
      return reply.code(400).send({ error: 'Проверьте ставки и получателей' });
    const current = settingsFor(month);
    if (
      coach !== null &&
      (!Number.isSafeInteger(coach) ||
        (coach !== current.coach &&
          !db.prepare(`SELECT 1 FROM users WHERE id=? AND status='active' AND instr(','||roles||',', ',coach,')>0`).get(coach)))
    )
      return reply.code(400).send({ error: 'Выберите пользователя с ролью тренера' });
    for (const id of goalies) {
      if (
        !current.goalies.includes(id) &&
        !db.prepare("SELECT 1 FROM users WHERE id=? AND position='G' AND status IN ('active','guest')").get(id)
      )
        return reply.code(400).send({ error: 'Выберите вратаря из списка' });
    }
    const paid = db.prepare('SELECT DISTINCT user_id FROM honoraria_payments WHERE month=?').all(month);
    if (paid.some((p) => (p.user_id === current.coach ? p.user_id !== coach : !goalies.includes(Number(p.user_id)))))
      return reply.code(409).send({ error: 'У получателя уже есть выплата за этот месяц' });
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(
        `INSERT INTO honoraria_months(month,coach,coach_rate) VALUES(?,?,?) ON CONFLICT(month)
        DO UPDATE SET coach=excluded.coach,coach_rate=excluded.coach_rate`,
      ).run(month, coach, coachRate);
      db.prepare('DELETE FROM honoraria_goalies WHERE month=?').run(month);
      const add = db.prepare('INSERT INTO honoraria_goalies VALUES(?,?)');
      for (const id of goalies) add.run(month, id);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    return { ok: true };
  });

  app.put<{ Params: Params; Body: { eventId: number; userId: number } }>(base + '/game-goalie', manage, (req, reply) => {
    const { eventId, userId } = req.body ?? {};
    const conflict = ledger(req.params.month, settingsFor(req.params.month)).conflicts.find((g) => g.eventId === eventId);
    if (!conflict?.choices.includes(userId)) return reply.code(400).send({ error: 'Выберите вратаря, который был на игре' });
    db.prepare('INSERT INTO honoraria_game_goalies VALUES(?,?) ON CONFLICT(event_id) DO UPDATE SET user_id=excluded.user_id').run(
      eventId,
      userId,
    );
    return { ok: true };
  });

  app.post<{ Params: Params; Body: { userId: number; amount: number; key: string } }>(base + '/payments', manage, async (req, reply) => {
    const { month } = req.params;
    const upload = req.isMultipart() ? await readUpload(req, 'honorarium-') : null;
    let proof = upload?.file ?? null;
    try {
      const fields = upload?.fields ?? req.body ?? {};
      const userId = Number(fields.userId),
        amount = Number(fields.amount),
        key = fields.key;
      if (
        typeof key !== 'string' ||
        !/^[0-9a-f-]{36}$/i.test(key) ||
        !Number.isSafeInteger(userId) ||
        !Number.isSafeInteger(amount) ||
        amount <= 0
      )
        return reply.code(400).send({ error: 'Проверьте получателя и сумму выплаты' });
      db.exec('BEGIN IMMEDIATE');
      let coachPayment = false;
      try {
        const existing = db.prepare('SELECT month,user_id,amount FROM honoraria_payments WHERE request_key=?').get(key);
        if (existing) {
          db.exec('ROLLBACK');
          if (existing.month !== month || existing.user_id !== userId || existing.amount !== amount)
            return reply.code(409).send({ error: 'Эта выплата уже записана' });
          return { ok: true };
        }
        const settings = settingsFor(month);
        const row = ledger(month, settings).rows.find((r) => r.userId === userId);
        if (!row || amount > row.balance) {
          db.exec('ROLLBACK');
          return reply.code(400).send({ error: 'Сумма превышает остаток к выплате' });
        }
        db.prepare('INSERT INTO honoraria_payments(month,user_id,amount,proof,request_key,paid_at) VALUES(?,?,?,?,?,?)').run(
          month,
          userId,
          amount,
          proof,
          key,
          nowIso(),
        );
        coachPayment = userId === settings.coach;
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      const hasProof = !!proof;
      proof = null;
      if (coachPayment)
        void dm(
          userId,
          `💸 Гонорар за ${month}: переведено ${amount} ₾.${hasProof ? ' Чек доступен в разделе «Гонорары».' : ''}`,
          `honoraria-${month}`,
        );
      return { ok: true };
    } finally {
      if (proof) unlinkSync(path.join(uploadsDir, proof));
    }
  });
}
