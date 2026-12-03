import { call, db, dms, event, seedTeam, settle, signup } from './helpers.ts';
import test from 'node:test';
import assert from 'node:assert/strict';

seedTeam();
const A = Number(db.prepare(`INSERT INTO squads(name, short) VALUES('Альфа', 'А')`).run().lastInsertRowid);
db.prepare('INSERT INTO user_squads(user_id, squad_id) VALUES (10, ?), (11, ?), (12, ?)').run(A, A, A);
function game() {
  const id = event({ type: 'game', title: 'Барсы' });
  db.prepare('INSERT INTO event_squads(event_id, squad_id) VALUES(?, ?)').run(id, A);
  return id;
}
const say = (as: number, e: number, text: unknown) => call(as, 'POST', `/api/events/${e}/message`, { text });

test('тренер пишет игрокам игры: каждому, кто идёт, — в личку; кто не идёт — не получает', async () => {
  const g = game();
  signup(g, 10);
  signup(g, 11);
  signup(g, 12, 'out');
  const r = await say(2, g, '  Сбор в 19:00 у раздевалки, белые майки  ');
  assert.equal(r.code, 200, JSON.stringify(r.json));
  assert.equal(r.json.sent, 2);
  await settle();
  for (const u of [10, 11]) {
    const m = dms(u).at(-1)!;
    assert.match(m, /Тренер/);
    assert.match(m, /к игре/);
    assert.match(m, /Сбор в 19:00 у раздевалки, белые майки$/);
  }
  assert.ok(!dms(12).some((m) => m.includes('Сбор в 19:00')), 'не идёт — не пишем');
});

test('написать можно и после опубликованных пятёрок: получают и те, кто в пятёрке, без новой публикации', async () => {
  const g = game();
  signup(g, 10);
  signup(g, 11);
  await call(2, 'PUT', `/api/events/${g}/lineup`, { items: [{ user_id: 10, team: '', line: 1, slot: 'C' }], publish: true });
  await settle();
  const n10 = dms(10).length;
  const r = await say(1, g, 'Меняем вратаря');
  assert.equal(r.json.sent, 2, 'и тот, кто в пятёрке, и кто записан без места');
  await settle();
  assert.equal(dms(10).length, n10 + 1, 'одно сообщение, пятёрки заново не шлём');
});

test('сообщения видны в карточке игры её игрокам, по порядку, с автором', async () => {
  const g = game();
  signup(g, 10);
  await say(2, g, 'Первое');
  await say(1, g, 'Второе');
  const d = (await call(11, 'GET', `/api/events/${g}`)).json;
  assert.deepEqual(d.messages.map((m: any) => [m.text, m.by]), [['Первое', 'Тренер'], ['Второе', 'Админ']]);
});

test('ограничения: только тренер/админ, только игры, не пусто, до 1000 символов, не отменённая', async () => {
  const g = game();
  signup(g, 10);
  assert.equal((await say(10, g, 'привет')).code, 403);
  assert.equal((await say(2, event(), 'на тренировку')).code, 400);
  assert.equal((await say(2, g, '   ')).code, 400);
  assert.equal((await say(2, g, 'а'.repeat(1001))).code, 400);
  assert.equal((await say(2, 99999, 'x')).code, 404);
  db.prepare('UPDATE events SET cancelled = 1 WHERE id = ?').run(g);
  assert.equal((await say(2, g, 'x')).code, 400);
});

test('спецсимволы в тексте не ломают разметку Telegram', async () => {
  const g = game();
  signup(g, 13);
  db.prepare('INSERT INTO user_squads(user_id, squad_id) VALUES (13, ?)').run(A);
  await say(2, g, 'Счёт <3:1> & вперёд');
  await settle();
  assert.match(dms(13).at(-1)!, /Счёт <3:1> & вперёд/);
});
