import { call, db, dms, event, seedTeam, settle, signup } from './helpers.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
const { runReminders } = await import('../src/reminders.ts');

seedTeam();

test('напоминание «идёшь?» не приходит тому, кто выбрал «Не буду ходить» в этом месяце; остальным — приходит', async () => {
  const e = event({ inHours: 5 });
  const month = new Date(Date.now() + 5 * 3600e3 + 4 * 3600e3).toISOString().slice(0, 7);
  const r = await call(1, 'POST', '/api/admin/periods', { month, budget: 1000, notify: false });
  await call(10, 'POST', `/api/finance/${r.json.id}/plan`, { plan: 'skip' });
  await runReminders(true);
  await settle();
  const asked = (u: number) => dms(u).some((m) => m.includes('идёшь'));
  assert.equal(asked(10), false, 'выбрал «Не буду ходить»');
  assert.equal(asked(11), true);
  // на игру «Не буду ходить» не влияет — это про тренировки
  void e;
});

test('после тренировки бот тренеру и админам ничего не пишет — отмечают сами, если захотят', async () => {
  const t = event({ inHours: -2, duration: 60 });
  signup(t, 10);
  const before = [dms(1).length, dms(2).length];
  await runReminders(true);
  await settle();
  const fresh = [...dms(1).slice(before[0]), ...dms(2).slice(before[1])];
  assert.ok(!fresh.some((m) => /кто (реально )?был/i.test(m)), fresh.join('\n'));
  void db;
});
