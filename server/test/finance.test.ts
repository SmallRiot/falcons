import { call, db, dms, event, seedTeam, settle, user } from './helpers.ts';
import test from 'node:test';
import assert from 'node:assert/strict';

seedTeam(); // в взносах: 1, 2, 10..14 (7 чел.), гость 20 — нет

const due = (pid: number, uid: number) => db.prepare('SELECT * FROM dues WHERE period_id = ? AND user_id = ?').get(pid, uid) as any;
const choose = (uid: number, pid: number, plan: string) => call(uid, 'POST', `/api/finance/${pid}/plan`, { plan });
/** Новый месяц. carry=false — стираем перенесённый из прошлого выбор, чтобы тесты не зависели друг от друга. */
async function period(month: string, budget = 1000, carry = false) {
  const r = await call(1, 'POST', '/api/admin/periods', { month, budget, partial_ratio: 0.7, donation_amount: 100, notify: false });
  assert.equal(r.code, 200, JSON.stringify(r.json));
  if (!carry) db.prepare(`UPDATE dues SET plan = NULL WHERE period_id = ? AND plan != 'exempt'`).run(r.json.id);
  return r.json.id as number;
}
const rates = async (pid: number) => (await call(1, 'GET', `/api/admin/periods/${pid}`)).json.rates;

test('расчёт ставок: бюджет делится на полных и частичных, донат и своя сумма — фиксированы, округление вверх до 5', async () => {
  const pid = await period('2030-01', 1000);
  await choose(10, pid, 'full');
  await choose(11, pid, 'full');
  await choose(12, pid, 'partial');
  await choose(13, pid, 'donation');
  await call(1, 'PATCH', `/api/admin/periods/${pid}/dues/14`, { custom_amount: 50 });
  const r = await rates(pid);
  // 1000 − 100 (донат) − 50 (своя) = 850 на 2 + 0.7 = 2.7 единицы → 314.8 → 315; частичный 0.7·315 = 220.5 → 225
  assert.equal(r.full, 315);
  assert.equal(r.partial, 225);
  assert.equal(r.calcFull, 315);
  assert.equal(r.nFull, 2);
  assert.equal(r.nPartial, 1);
  assert.equal(r.nDonation, 1);
  assert.equal(r.nUndecided, 2); // админ и тренер ещё не выбрали
  assert.equal(due(pid, 20), undefined, 'гость по Telegram платит за выходы, а не взносом');
});

test('итоговые суммы руками главнее расчёта; пустой частичный — от процента; можно вернуть расчёт', async () => {
  const pid = await period('2030-02', 1000);
  await choose(10, pid, 'full');
  await choose(11, pid, 'partial');
  let r = await rates(pid);
  const calc = r.full;
  assert.equal((await call(1, 'PATCH', `/api/admin/periods/${pid}`, { manual_full: 400, manual_partial: 250 })).code, 200);
  r = await rates(pid);
  assert.deepEqual([r.full, r.partial, r.calcFull, r.manual], [400, 250, calc, true]);
  await call(1, 'PATCH', `/api/admin/periods/${pid}`, { manual_full: 333, manual_partial: null });
  r = await rates(pid);
  assert.equal(r.partial, 235, '0.7 · 333 = 233.1 → вверх до 5');
  await call(1, 'PATCH', `/api/admin/periods/${pid}`, { manual_full: null, manual_partial: null });
  r = await rates(pid);
  assert.deepEqual([r.full, r.manual], [calc, false]);
});

test('при старте сбора фиксируются ручные суммы, каждому — личка с его суммой', async () => {
  const pid = await period('2030-03', 1000);
  await choose(10, pid, 'full');
  await choose(11, pid, 'partial');
  await choose(12, pid, 'donation');
  await call(1, 'PATCH', `/api/admin/periods/${pid}`, { manual_full: 500, manual_partial: 300, donation_amount: 120 });
  assert.equal((await call(1, 'PATCH', `/api/admin/periods/${pid}`, { locked: true })).code, 200);
  await settle();
  assert.deepEqual([due(pid, 10).amount, due(pid, 11).amount, due(pid, 12).amount], [500, 300, 120]);
  assert.ok(dms(10).some((t) => t.includes('500')), 'игрок получил сумму в личку');
  // выбрал после старта — по зафиксированным ставкам
  await choose(13, pid, 'partial');
  assert.equal(due(pid, 13).amount, 300);
  // после старта менять свой выбор нельзя
  assert.equal((await choose(10, pid, 'partial')).code, 400);
});

test('игрок не видит бюджет, расчёт и ручные суммы, пока сбор не начался', async () => {
  const pid = await period('2030-04', 1000);
  await call(1, 'PATCH', `/api/admin/periods/${pid}`, { manual_full: 400 });
  await call(1, 'PUT', `/api/admin/periods/${pid}/budget`, { plan: { days: [] }, budget: 1000 });
  const r = await call(10, 'GET', '/api/finance');
  const it = r.json.items.find((x: any) => x.period.id === pid);
  for (const k of ['budget', 'plan_json', 'manual_full', 'manual_partial']) assert.ok(!(k in it.period), `period.${k} утёк игроку`);
  for (const k of ['total', 'calcFull', 'calcPartial', 'manual']) assert.ok(!(k in it.rates), `rates.${k} утёк игроку`);
  assert.equal(it.rates.full, null);
  assert.equal(it.rates.partial, null);
});

test('«Не буду ходить»: 0 ₾, не считается в делёжке, в личку суммы нет, в новый месяц не переносится', async () => {
  const pid = await period('2030-05', 1000);
  await choose(10, pid, 'full');
  await choose(11, pid, 'skip');
  let r = await rates(pid);
  assert.equal(r.full, 1000, 'весь бюджет на единственного «полного»');
  assert.equal(r.nUndecided, 5, 'выбравший skip — не «не выбрал» (не выбрали 1, 2, 12, 13, 14)');
  await call(1, 'PATCH', `/api/admin/periods/${pid}`, { locked: true });
  await settle();
  assert.equal(due(pid, 11).amount, 0);
  assert.ok(!dms(11).some((t) => t.includes('мая') && t.includes('₾')), 'нулевую сумму не присылаем');
  // долгом не считается
  const debts = await call(11, 'GET', '/api/finance');
  assert.equal(debts.json.items.find((x: any) => x.period.id === pid).due.amount, 0);
  const next = await period('2030-06', 1000, true);
  assert.equal(due(next, 10).plan, 'full', 'обычный выбор переносится');
  assert.equal(due(next, 11).plan, null, '«Не буду ходить» не переносится');
});

test('освобождение навсегда: сразу «Освобождён» во всех месяцах, выбрать вариант нельзя, бот сообщает; снять — снова выбирает', async () => {
  user({ id: 30, first_name: 'Вратарь', position: 'G' });
  const pid = await period('2030-07', 1000);
  await choose(30, pid, 'full');
  assert.equal((await call(2, 'PUT', '/api/admin/dues-exempt/30', { exempt: true })).code, 403, 'тренер не может');
  assert.equal((await call(1, 'PUT', '/api/admin/dues-exempt/30', { exempt: true })).code, 200);
  await settle();
  assert.equal(due(pid, 30).plan, 'exempt');
  assert.equal(due(pid, 30).amount, 0);
  assert.ok(dms(30).some((t) => t.includes('навсегда')));
  const r = await choose(30, pid, 'partial');
  assert.equal(r.code, 400);
  assert.match(r.json.error, /освобождён/);
  const next = await period('2030-08', 1000);
  assert.equal(due(next, 30).plan, 'exempt', 'новый месяц — сразу освобождён');
  const detail = await call(1, 'GET', `/api/admin/periods/${next}`);
  assert.equal(detail.json.dues.find((d: any) => d.user.id === 30).user.dues_exempt, true);
  await call(1, 'PUT', '/api/admin/dues-exempt/30', { exempt: false });
  assert.equal(due(next, 30).plan, null, 'в открытом опросе снова выбирает сам');
  assert.equal((await choose(30, next, 'partial')).code, 200);
});

test('калькулятор бюджета: дни месяца из расписания (по Тбилиси), цены из прошлого месяца, итог становится бюджетом', async () => {
  const pid = await period('2030-09', 1000);
  // 1 сентября 00:30 по Тбилиси = 31 августа 20:30 UTC — это сентябрь
  db.prepare(`INSERT INTO events(type, starts_at) VALUES('training', '2030-08-31T20:30:00.000Z'), ('game', '2030-09-15T10:00:00.000Z'), ('training', '2030-10-01T10:00:00.000Z')`).run();
  db.prepare(`INSERT INTO events(type, starts_at, cancelled) VALUES('training', '2030-09-20T10:00:00.000Z', 1)`).run();
  let r = await call(1, 'GET', `/api/admin/periods/${pid}/budget`);
  assert.deepEqual(r.json.events, [{ type: 'training', date: '2030-09-01' }, { type: 'game', date: '2030-09-15' }]);
  assert.equal(r.json.plan, null);
  const plan = { ice: 300, flood: 50, coach: 100, goalie: 50, goalies: 2, days: r.json.events, extras: [] };
  assert.equal((await call(2, 'PUT', `/api/admin/periods/${pid}/budget`, { plan, budget: 750 })).code, 403, 'только админ');
  assert.equal((await call(1, 'PUT', `/api/admin/periods/${pid}/budget`, { plan, budget: 0 })).code, 400);
  assert.equal((await call(1, 'PUT', `/api/admin/periods/${pid}/budget`, { plan, budget: 750 })).json.budget, 750);
  r = await call(1, 'GET', `/api/admin/periods/${pid}/budget`);
  assert.deepEqual(r.json.plan, plan);
  assert.equal(r.json.budget, 750);
  const next = await period('2030-10', 1000);
  r = await call(1, 'GET', `/api/admin/periods/${next}/budget`);
  assert.equal(r.json.prev.ice, 300, 'следующий месяц видит цены прошлого');
});

test('оплата: скрин → на проверке → «деньги пришли» снимает блок записи', async () => {
  const pid = await period('2030-11', 700);
  await choose(12, pid, 'full');
  await call(1, 'PATCH', `/api/admin/periods/${pid}`, { locked: true });
  await call(1, 'POST', '/api/admin/block-debtors');
  assert.equal((db.prepare('SELECT signup_blocked b FROM users WHERE id = 12').get() as any).b, 1);
  await call(1, 'PATCH', `/api/admin/periods/${pid}/dues/12`, { status: 'paid' });
  // ещё долги за прошлые месяцы могли остаться — проверяем, что этот закрыт
  assert.equal(due(pid, 12).status, 'paid');
  const left = (db.prepare(`SELECT COUNT(*) c FROM dues d JOIN periods p ON p.id = d.period_id WHERE d.user_id = 12 AND p.locked = 1 AND d.status IN ('unpaid','rejected') AND COALESCE(d.amount,0) > 0`).get() as any).c;
  assert.equal((db.prepare('SELECT signup_blocked b FROM users WHERE id = 12').get() as any).b, left ? 1 : 0);
});

test('админские ручки взносов закрыты от игроков и тренера', async () => {
  for (const [m, u] of [['GET', '/api/admin/periods'], ['POST', '/api/admin/periods'], ['GET', '/api/admin/periods/1/budget']] as const) {
    assert.equal((await call(10, m, u, m === 'POST' ? {} : undefined)).code, 403, `${m} ${u} игроку`);
    assert.equal((await call(2, m, u, m === 'POST' ? {} : undefined)).code, 403, `${m} ${u} тренеру`);
  }
  void event;
});

test('бюджет импортирует обе игры в один день с дивизионами их составов', async () => {
  const pid = await period('2031-12', 1000);
  for (const division of [1, 2]) {
    const squad = db.prepare('INSERT INTO squads(name,short,division) VALUES(?,?,?)').run('Falcons','Д'+division,division);
    const game = db.prepare("INSERT INTO events(type,starts_at) VALUES('game','2031-12-05T21:00:00.000Z')").run();
    db.prepare('INSERT INTO event_squads(event_id,squad_id) VALUES(?,?)').run(game.lastInsertRowid,squad.lastInsertRowid);
  }
  const response = await call(1,'GET',`/api/admin/periods/${pid}/budget`);
  assert.deepEqual(response.json.events,[1,2].map(division=>({date:'2031-12-06',type:'game',division})));
});
