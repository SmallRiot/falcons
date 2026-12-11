import { app, call, db, seedTeam, signup, user, dms } from './helpers.ts';
import test, { before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const month = '2020-12';
const url = '/api/honoraria/' + month;
const recipients = { coach: 2, coachRate: 100, goalies: [30] };
before(() => {
  seedTeam();
  user({ id: 30, position: 'G' });
  user({ id: 31, position: 'G' });
  user({ id: 40, roles: 'admin' });
  user({ id: 41, roles: 'admin', status: 'pending' });
  const ins = db.prepare('INSERT INTO events(type,starts_at,score_us,score_them,cancelled) VALUES(?,?,?,?,?)');
  const cases = [
    ['training', null, null, 0],
    ['game', 3, 1, 0],
    ['game', 1, 2, 0],
    ['training', null, null, 1],
    ['training', null, null, 0],
  ] as const;
  for (const [i, [type, a, b, c]] of cases.entries()) {
    const id = Number(ins.run(type, '2020-12-06T09:00:00Z', a, b, c).lastInsertRowid);
    if (type === 'game') {
      const squad = db.prepare('INSERT INTO squads(name,short,division) VALUES(?,?,?)').run('Состав', 'Д', i).lastInsertRowid;
      db.prepare('INSERT INTO event_squads VALUES(?,?)').run(id, squad);
    }
    for (const uid of [2, 30, 31]) {
      signup(id, uid);
      if (i === 4) db.prepare('UPDATE signups SET attended=0 WHERE event_id=? AND user_id=?').run(id, uid);
    }
  }
});
beforeEach(async () => {
  db.exec('DELETE FROM honoraria_payments; DELETE FROM notifications; UPDATE events SET score_us=3 WHERE score_them=1');
  assert.equal((await call(1, 'PUT', url + '/recipients', recipients)).code, 200);
});

test('гонорары по записи, дивизиону и счёту; выплаты и права получателя', async () => {
  assert.equal((await call(2, 'PUT', url + '/recipients', recipients)).code, 403);
  const all = (await call(1, 'GET', url)).json;
  assert.deepEqual(
    all.rows.map((r: any) => [r.userId, r.earned]),
    [
      [2, 200],
      [30, 120],
    ],
  );
  assert.equal((await call(30, 'GET', url)).code, 403);
  assert.equal((await call(31, 'GET', url)).code, 403);
  const coach = (await call(2, 'GET', url)).json;
  assert.deepEqual(
    coach.rows.map((r: any) => r.userId),
    [2],
  );
  assert.ok(!coach.candidates && !coach.settings);
  const pay = { userId: 2, amount: 70, key: '8b91c112-86bb-4106-ae3f-83f36c08de77' };
  assert.equal((await call(2, 'POST', url + '/payments', pay)).code, 403);
  for (let i = 0; i < 2; i++) assert.equal((await call(1, 'POST', url + '/payments', pay)).code, 200);
  assert.equal((await call(2, 'GET', url)).json.rows[0].paid, 70);
  assert.equal(dms(2).filter((x) => x.includes('70')).length, 1);
  assert.equal((await call(1, 'PUT', url + '/recipients', { ...recipients, coach: null })).code, 409);
  assert.equal((await call(1, 'POST', url + '/payments', { ...pay, key: 'bb4f4923-90ab-42dc-9290-7b478960f33b', amount: 131 })).code, 400);
  db.prepare('UPDATE events SET score_us=0 WHERE score_us=3').run();
  assert.equal((await call(1, 'GET', url)).json.rows[1].earned, 90);
  assert.equal((await call(2, 'GET', '/api/honoraria/2020-11')).json.rows.length, 0);
});

test('администраторы видят оба чека, личный чек также доступен тренеру', async () => {
  for (const userId of [2, 30]) {
    const form = new FormData();
    form.set('key', crypto.randomUUID());
    form.set('userId', String(userId));
    form.set('amount', '10');
    form.set('proof', new Blob(['test receipt'], { type: 'application/pdf' }), 'check.pdf');
    const body = new Response(form);
    const result = await app.inject({
      method: 'POST',
      url: url + '/payments',
      headers: { 'x-dev-user': '40', 'content-type': body.headers.get('content-type')! },
      payload: Buffer.from(await body.arrayBuffer()),
    });
    assert.equal(result.statusCode, 200);
    const receipt = (await call(1, 'GET', url)).json.rows.find((r: any) => r.userId === userId).payments[0].proof;
    assert.ok(receipt?.endsWith('.pdf'));
    for (const viewer of [1, 2, 30, 40, 41]) {
      const file = await app.inject({ method: 'GET', url: '/api/files/' + receipt, headers: { 'x-dev-user': String(viewer) } });
      assert.equal(file.statusCode, viewer === 1 || viewer === 40 || (viewer === 2 && userId === 2) ? 200 : 403);
    }
  }
  assert.equal(dms(30).length, 0);
});

test('если на игре были два оплачиваемых вратаря, администратор выбирает одного', async () => {
  assert.equal((await call(40, 'PUT', url + '/recipients', { coach: 2, coachRate: 100, goalies: [30, 31] })).code, 200);
  const before = (await call(1, 'GET', url)).json;
  assert.equal(before.conflicts.length, 2);
  const game = before.conflicts[0].eventId;
  assert.equal((await call(40, 'PUT', url + '/game-goalie', { eventId: game, userId: 31 })).code, 200);
  const after = (await call(1, 'GET', url)).json;
  assert.equal(after.rows[1].earned, 30);
  assert.equal(after.rows[2].earned, 90);
  assert.equal((await call(2, 'GET', url)).json.conflicts, undefined);
});

test('права на настройки и отчёт определяются действующей ролью администратора, в том числе у тренера', async () => {
  for (const id of [1, 2, 30, 40, 41]) {
    assert.equal((await call(id, 'GET', '/api/me')).json.user.canManageHonoraria, id === 1 || id === 40);
  }
  assert.deepEqual((await call(40, 'GET', url)).json, (await call(1, 'GET', url)).json);
  assert.equal((await call(41, 'GET', url)).code, 403);
  assert.equal((await call(41, 'PUT', url + '/recipients', recipients)).code, 403);
  db.prepare("UPDATE users SET roles='coach,admin' WHERE id=2").run();
  try {
    assert.deepEqual((await call(2, 'GET', url)).json, (await call(1, 'GET', url)).json);
  } finally {
    db.prepare("UPDATE users SET roles='coach' WHERE id=2").run();
  }
});

test('правки прошедшей тренировки пересчитывают выходы и остаток с учётом уже сделанных переводов', async () => {
  const past = '/api/honoraria/2020-10';
  const eventId = Number(db.prepare("INSERT INTO events(type,starts_at) VALUES('training','2020-10-03T12:00:00.000Z')").run().lastInsertRowid);
  signup(eventId, 2);
  signup(eventId, 30, 'out');
  assert.equal((await call(1, 'PUT', past + '/recipients', recipients)).code, 200);
  const totals = async () => (await call(1, 'GET', past)).json.rows.map((r: any) => [r.earned, r.paid, r.balance]);
  assert.deepEqual(await totals(), [[100, 0, 100], [0, 0, 0]]);
  assert.equal((await call(1, 'POST', past + '/payments', { userId: 2, amount: 50, key: crypto.randomUUID() })).code, 200);
  const players = '/api/events/' + eventId + '/players';
  assert.equal((await call(1, 'POST', players, { user_id: 30 })).code, 200);
  assert.deepEqual(await totals(), [[100, 50, 50], [30, 0, 30]]);
  assert.equal((await call(1, 'DELETE', players + '/2')).code, 200);
  assert.equal((await call(1, 'PUT', '/api/console/attendance', { event_id: eventId, user_id: 30, present: false })).code, 200);
  assert.deepEqual(await totals(), [[0, 50, -50], [0, 0, 0]]);
  assert.equal((await call(1, 'PUT', '/api/console/attendance', { event_id: eventId, user_id: 2, present: true })).code, 200);
  assert.deepEqual(await totals(), [[100, 50, 50], [0, 0, 0]]);
});
