import { call, clearOutbox, db, dms, event, outbox, seedTeam, settle, signup, user } from './helpers.ts';
import test from 'node:test';
import assert from 'node:assert/strict';

seedTeam();
const sq = (name: string) => Number(db.prepare(`INSERT INTO squads(name, short) VALUES(?, ?)`).run(name, name.slice(0, 3)).lastInsertRowid);
const A = sq('Альфа');
const B = sq('Бета');
db.prepare('INSERT INTO user_squads(user_id, squad_id) VALUES (10, ?), (11, ?), (12, ?)').run(A, A, B);
const plain = (r: unknown) => (r ? { ...(r as object) } : undefined) as any;
const st = (e: number, u: number) => plain(db.prepare('SELECT status, attended FROM signups WHERE event_id = ? AND user_id = ?').get(e, u));
const fee = (e: number, u: number) => plain(db.prepare('SELECT amount, status FROM guest_fees WHERE event_id = ? AND user_id = ?').get(e, u));
const game = (squad: number) => {
  const id = event({ type: 'game', title: 'Барсы' });
  db.prepare('INSERT INTO event_squads(event_id, squad_id) VALUES(?, ?)').run(id, squad);
  return id;
};

test('длительность необязательна при создании серии, в карточке и в сообщении', async () => {
  const dates = [1, 2].map((days) => new Date(Date.now() + days * 864e5).toISOString());
  clearOutbox();
  const r = await call(1, 'POST', '/api/events', { type: 'game', starts_at_list: dates });
  assert.equal(r.code, 200);
  assert.equal(r.json.count, 2);
  for (const id of r.json.ids) assert.equal((await call(10, 'GET', `/api/events/${id}`)).json.duration_min, null);
  assert.equal(outbox().filter((m) => m.includes('Игра')).length, 2);
  assert.doesNotMatch(outbox().join('\n'), /Длительность/);
});

test('заданная длительность видна в сообщении, сохраняется при правке других полей и очищается явно', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-08T12:00:00+04:00') });
  clearOutbox();
  const r = await call(1, 'POST', '/api/events', { starts_at: '2026-12-09T20:00:00+04:00', duration_min: 75 });
  assert.match(outbox().join('\n'), /75 мин/);
  const url = `/api/events/${r.json.id}`;
  assert.equal((await call(1, 'PATCH', url, { title: 'Тренировка' })).code, 200);
  assert.equal((await call(10, 'GET', url)).json.duration_min, 75);
  assert.equal((await call(1, 'PATCH', url, { duration_min: null })).code, 200);
  assert.equal((await call(10, 'GET', url)).json.duration_min, null);
});

/* ---------- запись игрока на событие ---------- */

test('запись: «иду» / «не иду» / резерв сверх лимита мест', async () => {
  const e = event({ capacity: 2 });
  for (const u of [10, 11, 12]) assert.equal((await call(u, 'POST', `/api/events/${e}/signup`, { status: 'in' })).code, 200);
  const d = (await call(1, 'GET', `/api/events/${e}`)).json;
  assert.deepEqual(d.players.map((p: any) => [p.id, p.reserve]), [[10, false], [11, false], [12, true]]);
  await call(10, 'POST', `/api/events/${e}/signup`, { status: 'out' });
  const d2 = (await call(1, 'GET', `/api/events/${e}`)).json;
  assert.equal(d2.players.find((p: any) => p.id === 12).reserve, false, 'освободилось место — резерв поднялся');
  assert.deepEqual(d2.notGoing.map((p: any) => p.id), [10]);
});

test('запись запрещена: должнику, на прошедшее, на отменённое, на игру чужого состава', async () => {
  db.prepare('UPDATE users SET signup_blocked = 1 WHERE id = 13').run();
  const e = event();
  assert.match((await call(13, 'POST', `/api/events/${e}/signup`, { status: 'in' })).json.error, /долг/);
  assert.equal((await call(13, 'POST', `/api/events/${e}/signup`, { status: 'out' })).code, 200, '«не иду» должнику можно');
  db.prepare('UPDATE users SET signup_blocked = 0 WHERE id = 13').run();
  assert.match((await call(10, 'POST', `/api/events/${event({ inHours: -1 })}/signup`, { status: 'in' })).json.error, /началось/);
  const c = event();
  db.prepare('UPDATE events SET cancelled = 1 WHERE id = ?').run(c);
  assert.match((await call(10, 'POST', `/api/events/${c}/signup`, { status: 'in' })).json.error, /отменено/);
  assert.match((await call(12, 'POST', `/api/events/${game(A)}/signup`, { status: 'in' })).json.error, /другого состава/);
});

test('кто идёт на игру видят только игроки её состава, тренер и админ', async () => {
  const g = game(A);
  signup(g, 10);
  assert.deepEqual((await call(11, 'GET', `/api/events/${g}`)).json.players.map((p: any) => p.id), [10]);
  assert.equal((await call(2, 'GET', `/api/events/${g}`)).json.rosterHidden, false);
  assert.equal((await call(12, 'GET', `/api/events/${g}`)).code, 404, 'игрок другого состава игру не видит');
  // тренировку видят все
  const t = event();
  signup(t, 10);
  assert.equal((await call(12, 'GET', `/api/events/${t}`)).json.players.length, 1);
});

test('гость по Telegram: запись создаёт оплату за выход, отказ её убирает', async () => {
  const e = event();
  await call(20, 'POST', `/api/events/${e}/signup`, { status: 'in' });
  assert.deepEqual(fee(e, 20), { amount: 30, status: 'unpaid' });
  await call(20, 'POST', `/api/events/${e}/signup`, { status: 'out' });
  assert.equal(fee(e, 20), undefined);
});

/* ---------- слово тренера к пятёркам ---------- */

const line = (u: number, slot: string, lineNo = 1) => ({ user_id: u, team: '', line: lineNo, slot });

test('вратари обозначены воротами в посте тренировки и личном сообщении о пятёрке', async () => {
  const e = event();
  user({ id: 37, first_name: 'Лев', position: 'G' });
  signup(e, 37);
  const { notifyEventCreated } = await import('../src/telegram.ts');
  const { getEvent } = await import('../src/signup.ts');
  clearOutbox();
  await notifyEventCreated(getEvent(e)!);
  assert.ok(outbox().some((m) => m.includes('🥅 Вратари: Лев')));
  await call(2, 'PUT', `/api/events/${e}/lineup`, { items: [line(37, 'G1', 0)], publish: true });
  assert.ok(dms(37).some((m) => m.includes('в воротах 🥅')));
});

test('слово тренера к игре: сохраняется, игроки видят его только после публикации, приходит в личку с пятёркой', async () => {
  const g = game(A);
  signup(g, 10);
  signup(g, 11);
  const items = [line(10, 'C'), line(11, 'LW')];
  assert.equal((await call(10, 'PUT', `/api/events/${g}/lineup`, { items, coach_note: 'x' })).code, 403, 'игрок не может');
  await call(2, 'PUT', `/api/events/${g}/lineup`, { items, publish: false, coach_note: '  Играем от обороны  ' });
  assert.equal((await call(2, 'GET', `/api/events/${g}`)).json.coach_note, 'Играем от обороны', 'тренер видит черновик, пробелы обрезаны');
  assert.equal((await call(10, 'GET', `/api/events/${g}`)).json.coach_note, null, 'игрок не видит до публикации');
  const r = await call(2, 'PUT', `/api/events/${g}/lineup`, { items, publish: true });
  assert.equal(r.json.notified, 2);
  await settle();
  assert.equal((await call(10, 'GET', `/api/events/${g}`)).json.coach_note, 'Играем от обороны', 'без coach_note в запросе заметка не стирается');
  for (const u of [10, 11]) assert.ok(dms(u).some((t) => t.includes('Тренер: Играем от обороны')), `игрок ${u} получил слово тренера`);
  assert.ok(!outbox().some((t) => t.includes('Пятёрки готовы') && t.includes('Играем')), 'пятёрки игры в общий чат не идут');
});

test('новое слово тренера к игре уходит всем в пятёрках, даже если их места не менялись', async () => {
  const g = game(A);
  signup(g, 10);
  signup(g, 11);
  const items = [line(10, 'C'), line(11, 'LW')];
  await call(2, 'PUT', `/api/events/${g}/lineup`, { items, publish: true });
  const before = dms(10).length;
  assert.equal((await call(2, 'PUT', `/api/events/${g}/lineup`, { items, publish: true })).json.notified, 0, 'без изменений — никому');
  const r = await call(2, 'PUT', `/api/events/${g}/lineup`, { items, publish: true, coach_note: 'Больше бросков' });
  assert.equal(r.json.notified, 2);
  await settle();
  assert.ok(dms(10).slice(before).some((t) => t.includes('Больше бросков')));
});

test('слово тренера к тренировке: в общий чат вместе с пятёрками; поменял после публикации — отдельным сообщением', async () => {
  const t = event();
  signup(t, 10);
  signup(t, 12);
  const items = [line(10, 'C'), line(12, 'LW')];
  clearOutbox();
  await call(2, 'PUT', `/api/events/${t}/lineup`, { items, publish: true, coach_note: 'Катание и броски' });
  await settle();
  assert.ok(outbox().some((m) => m.includes('Пятёрки готовы') && m.includes('Тренер: Катание и броски')), outbox().join('\n'));
  clearOutbox();
  await call(2, 'PUT', `/api/events/${t}/lineup`, { items, publish: true, coach_note: 'Возьмите белые майки' });
  await settle();
  assert.ok(outbox().some((m) => m.includes('Тренер к тренировке') && m.includes('Возьмите белые майки')), outbox().join('\n'));
  assert.ok(!outbox().some((m) => m.includes('Пятёрки готовы')), 'картинку в чат второй раз не шлём');
});

test('слово тренера обрезается до 600 символов, пустое — стирается', async () => {
  const t = event();
  await call(2, 'PUT', `/api/events/${t}/lineup`, { items: [], coach_note: 'а'.repeat(900) });
  assert.equal((await call(2, 'GET', `/api/events/${t}`)).json.coach_note.length, 600);
  await call(2, 'PUT', `/api/events/${t}/lineup`, { items: [], coach_note: '   ' });
  assert.equal((await call(2, 'GET', `/api/events/${t}`)).json.coach_note, null);
});

/* ---------- кто реально был ---------- */

test('отметка «кто был»: записавшиеся, пришедшие без записи, кандидаты; посещаемость считается по отметкам', async () => {
  const t = event({ inHours: -3 });
  signup(t, 10);
  signup(t, 11);
  assert.equal((await call(10, 'GET', `/api/events/${t}/attendance`)).code, 403, 'игроку нельзя');
  assert.equal((await call(10, 'PUT', '/api/console/attendance', { event_id: t, user_id: 12, present: true })).code, 403);
  let a = (await call(2, 'GET', `/api/events/${t}/attendance`)).json;
  assert.equal(a.started, true);
  assert.deepEqual(a.people.map((p: any) => [p.user.id, p.present]), [[10, true], [11, true]]);
  assert.ok(a.candidates.some((u: any) => u.id === 12) && !a.candidates.some((u: any) => u.id === 10));
  await call(2, 'PUT', '/api/console/attendance', { event_id: t, user_id: 11, present: false });
  await call(2, 'PUT', '/api/console/attendance', { event_id: t, user_id: 12, present: true });
  assert.deepEqual(st(t, 12), { status: 'out', attended: 1 }, 'пришёл без записи: не в «Идут», но был');
  a = (await call(2, 'GET', `/api/events/${t}/attendance`)).json;
  assert.deepEqual(
    a.people.map((p: any) => [p.user.id, p.status, p.present]),
    [[10, 'in', true], [11, 'in', false], [12, 'out', true]],
  );
  const people = (await call(2, 'GET', '/api/people')).json.people;
  const t30 = (id: number) => people.find((p: any) => p.user.id === id).trainings30;
  assert.ok(t30(12) >= 1, 'без записи, но был — засчитано');
  const p11 = (await call(2, 'GET', '/api/people/11')).json.history.find((h: any) => h.id === t);
  assert.equal(p11.attended, 0, 'записался и не пришёл — в истории «не пришёл»');
});

test('гость по Telegram отмечен «был» без записи — оплата за выход и реквизиты; «нет» — оплата убирается', async () => {
  const t = event({ inHours: -3 });
  await call(2, 'PUT', '/api/console/attendance', { event_id: t, user_id: 20, present: true });
  await settle();
  assert.deepEqual(fee(t, 20), { amount: 30, status: 'unpaid' });
  assert.ok(dms(20).some((m) => m.includes('30 ₾')), 'гость получил реквизиты');
  await call(2, 'PUT', '/api/console/attendance', { event_id: t, user_id: 20, present: false });
  assert.equal(fee(t, 20), undefined);
  // оплаченную не трогаем
  await call(2, 'PUT', '/api/console/attendance', { event_id: t, user_id: 20, present: true });
  db.prepare(`UPDATE guest_fees SET status = 'paid' WHERE event_id = ? AND user_id = 20`).run(t);
  await call(2, 'PUT', '/api/console/attendance', { event_id: t, user_id: 20, present: false });
  assert.equal(fee(t, 20).status, 'paid');
});

/* ---------- тренер сам записывает игрока ---------- */

test('тренер записывает игрока до события: попадает в «Идут», игроку — личка с «Иду / Не иду», должник тоже можно', async () => {
  const e = event();
  db.prepare('UPDATE users SET signup_blocked = 1 WHERE id = 13').run();
  assert.equal((await call(10, 'POST', `/api/events/${e}/players`, { user_id: 13 })).code, 403, 'игрок не может');
  assert.equal((await call(2, 'POST', `/api/events/${e}/players`, { user_id: 13 })).code, 200);
  db.prepare('UPDATE users SET signup_blocked = 0 WHERE id = 13').run();
  await settle();
  assert.equal(st(e, 13).status, 'in');
  assert.ok(dms(13).some((m) => m.includes('Тренер записал тебя')));
  const again = await call(1, 'POST', `/api/events/${e}/players`, { user_id: 13 });
  assert.equal(again.code, 400);
  assert.match(again.json.error, /уже записан/);
  assert.equal((await call(2, 'POST', `/api/events/${e}/players`, { user_id: 999 })).code, 404);
});

test('тренер записывает гостя по Telegram — одна личка с оплатой; на прошедшее — без лички', async () => {
  const e = event();
  const before = dms(20).length;
  await call(2, 'POST', `/api/events/${e}/players`, { user_id: 20 });
  await settle();
  assert.deepEqual(fee(e, 20), { amount: 30, status: 'unpaid' });
  assert.equal(dms(20).length - before, 1);
  const past = event({ inHours: -5 });
  const n = dms(14).length;
  await call(2, 'POST', `/api/events/${past}/players`, { user_id: 14 });
  await settle();
  assert.equal(st(past, 14).status, 'in');
  assert.equal(dms(14).length, n, 'задним числом не пишем');
});

test('тренер убирает любого: запись, место в пятёрке и неоплаченный выход гостя', async () => {
  const e = event();
  signup(e, 10);
  await call(20, 'POST', `/api/events/${e}/signup`, { status: 'in' });
  await call(2, 'PUT', `/api/events/${e}/lineup`, { items: [line(10, 'C'), line(20, 'LW')] });
  assert.equal((await call(11, 'DELETE', `/api/events/${e}/players/10`)).code, 403);
  await call(2, 'DELETE', `/api/events/${e}/players/10`);
  await call(2, 'DELETE', `/api/events/${e}/players/20`);
  assert.equal(st(e, 10), undefined);
  assert.equal(fee(e, 20), undefined);
  assert.equal((db.prepare('SELECT COUNT(*) c FROM lineups WHERE event_id = ?').get(e) as any).c, 0);
});

test('нельзя записать на отменённое событие', async () => {
  const e = event();
  db.prepare('UPDATE events SET cancelled = 1 WHERE id = ?').run(e);
  assert.equal((await call(2, 'POST', `/api/events/${e}/players`, { user_id: 10 })).code, 400);
  void user;
});
