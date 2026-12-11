import { db } from './db.ts';
import { PRESENT_SQL } from './signup.ts';
import { EVENT_DIVISION_SQL } from './squads.ts';
import { DEFAULT_COACH_RATE, GOALIE_RATE, WIN_BONUS } from '../../shared/budget.ts';
import { rosterName } from '../../shared/roster.ts';

export type Recipients = { coach: number | null; coachRate: number; goalies: number[] };

export function settingsFor(month: string): Recipients {
  const saved = db.prepare('SELECT coach, coach_rate FROM honoraria_months WHERE month=?').get(month);
  const goalies = db
    .prepare('SELECT user_id FROM honoraria_goalies WHERE month=? ORDER BY user_id')
    .all(month)
    .map((r) => Number(r.user_id));
  if (saved) return { coach: saved.coach as number | null, coachRate: Number(saved.coach_rate), goalies };
  const period = db.prepare('SELECT plan_json FROM periods WHERE month=?').get(month);
  const planned = period?.plan_json ? JSON.parse(String(period.plan_json))?.coach : null;
  return { coach: null, coachRate: Number.isSafeInteger(planned) && planned >= 0 ? planned : DEFAULT_COACH_RATE, goalies };
}

type Visit = {
  id: number;
  title: string | null;
  starts_at: string;
  type: 'training' | 'game';
  division: number | null;
  won: number;
  user_id: number;
  chosen: number | null;
};
type Payment = { userId: number; amount: number; proof: string | null; paidAt: string; id: number };

export function ledger(month: string, settings: Recipients, viewer?: number) {
  const { coach, coachRate, goalies } = settings;
  const visits = db
    .prepare(
      `SELECT e.id,e.title,e.starts_at,e.type,${EVENT_DIVISION_SQL} division,
      (e.score_us IS NOT NULL AND e.score_them IS NOT NULL AND e.score_us > e.score_them) won,
      s.user_id, g.user_id chosen FROM events e JOIN signups s ON e.id=s.event_id
      LEFT JOIN honoraria_game_goalies g ON g.event_id=e.id
      WHERE e.cancelled=0 AND ${PRESENT_SQL} AND e.starts_at<=? AND strftime('%Y-%m',e.starts_at,'+4 hours')=?
      ORDER BY e.starts_at,e.id,s.user_id`,
    )
    .all(new Date().toISOString(), month) as unknown as Visit[];
  const keepers = new Map<number, number[]>();
  const goalieSet = new Set(goalies);
  for (const v of visits) {
    if (v.type === 'game' && goalieSet.has(v.user_id)) {
      const ids = keepers.get(v.id) ?? [];
      ids.push(v.user_id);
      keepers.set(v.id, ids);
    }
  }
  const payments = db
    .prepare(`SELECT id,user_id userId,amount,proof,paid_at paidAt FROM honoraria_payments WHERE month=? ORDER BY id DESC`)
    .all(month) as unknown as Payment[];
  const conflicts = visits
    .filter((v) => {
      const ids = keepers.get(v.id);
      return ids && ids.length > 1 && v.user_id === ids[0];
    })
    .map((v) => ({ eventId: v.id, title: v.title, starts_at: v.starts_at, choices: keepers.get(v.id)!, chosen: v.chosen }));
  const ids = viewer === undefined ? [...(coach === null ? [] : [coach]), ...goalies] : coach === viewer ? [viewer] : [];
  const rows = ids.map((userId) => {
    const isCoach = userId === coach;
    const name = db.prepare('SELECT first_name,last_name FROM users WHERE id=?').get(userId) as {
      first_name: string;
      last_name: string | null;
    };
    const entries = visits
      .filter((v) => v.user_id === userId)
      .flatMap((v) => {
        if (isCoach && v.type === 'game' && v.division !== 2) return [];
        if (!isCoach && (keepers.get(v.id)?.length ?? 0) > 1 && v.chosen !== userId) return [];
        const base = isCoach ? coachRate : GOALIE_RATE;
        const bonus = !isCoach && v.type === 'game' && v.won ? WIN_BONUS : 0;
        return [{ eventId: v.id, title: v.title, starts_at: v.starts_at, type: v.type, division: v.division, base, bonus }];
      });
    const transfers = payments.filter((p) => p.userId === userId);
    const earned = entries.reduce((sum, e) => sum + e.base + e.bonus, 0);
    const paid = transfers.reduce((sum, p) => sum + p.amount, 0);
    return {
      userId,
      name: rosterName(name),
      kind: isCoach ? 'coach' : 'goalie',
      entries,
      payments: transfers,
      earned,
      paid,
      balance: earned - paid,
    };
  });
  return { rows, conflicts };
}
