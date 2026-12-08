import { call, clearOutbox, db, outbox, seedTeam } from './helpers.ts';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
const { runAnnouncements } = await import('../src/reminders.ts');

seedTeam();
beforeEach(() => db.exec('DELETE FROM events'));

test('анонсы тренировок открываются в воскресенье в 19:00 по Тбилиси сразу на всю следующую неделю', async (t) => {
  const clock = (value: string) => Date.parse(value + '+04:00');
  t.mock.timers.enable({ apis: ['Date'], now: clock('2026-12-08T12:00') });
  const create = (type: string, dates: string[], notify = true) =>
    call(1, 'POST', '/api/events', { type, starts_at_list: dates.map((d) => d + '+04:00'), notify });
  const trainings = await create('training', ['2026-12-10T20:00', '2026-12-14T00:30', '2026-12-20T23:30', '2026-12-21T00:15']);
  assert.equal(trainings.json.announced, 1);
  assert.equal((await create('game', ['2026-12-14T20:00'])).json.announced, 1);
  await create('training', ['2026-12-15T20:00'], false);
  const cancelled = await create('training', ['2026-12-16T20:00']);
  await call(1, 'PATCH', '/api/events/' + cancelled.json.id, { cancelled: true });
  const alreadyPosted = await create('training', ['2026-12-17T20:00']);
  db.prepare('UPDATE events SET tg_message_id=123 WHERE id=?').run(alreadyPosted.json.id);
  clearOutbox();
  t.mock.timers.setTime(clock('2026-12-13T18:59'));
  await runAnnouncements();
  assert.equal(outbox().length, 0);
  t.mock.timers.setTime(clock('2026-12-13T19:00'));
  await Promise.all([runAnnouncements(), runAnnouncements()]);
  assert.equal(outbox().length, 2);
  assert.match(outbox()[0], /14 декабря/);
  assert.match(outbox()[1], /20 декабря/);
  clearOutbox();
  t.mock.timers.setTime(clock('2026-12-15T12:00'));
  await runAnnouncements();
  assert.equal(outbox().length, 0);
  assert.equal((await create('training', ['2026-12-18T20:00'])).json.announced, 1);
  assert.equal((await create('training', ['2026-12-23T20:00'])).json.announced, 0);
});

test('после пропущенного воскресенья бот подхватывает будущие тренировки своей недели даже на стыке лет', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-28T11:00:00+04:00') });
  const queued = db.prepare("INSERT INTO events(type, title, starts_at, announce_pending) VALUES('training', ?, ?, 1)");
  for (const [title, date] of [
    ['Уже прошла', '2026-12-28T09:00:00+04:00'],
    ['Первая в январе', '2027-01-03T23:00:00+04:00'],
    ['Ещё через неделю', '2027-01-04T00:05:00+04:00'],
  ]) queued.run(title, new Date(date).toISOString());
  clearOutbox();
  await runAnnouncements();
  await runAnnouncements();
  assert.equal(outbox().length, 1);
  assert.match(outbox()[0], /Первая в январе/);
});
