import test from 'node:test';
import assert from 'node:assert/strict';
import * as budget from './budget.ts';
import type { BudgetPlan } from './budget.ts';

const plan: BudgetPlan = { ice: 300, flood: 50, coach: 100, goalie: 30, goalies: 2, days: [], extras: [] };
test('Д1 резервирует 60, Д2 — 160, две игры 6-го стоят 220', () => {
  const days = [
    { date: '2026-12-06', type: 'game', division: 1 },
    { date: '2026-12-06', type: 'game', division: 2 },
  ] as const;
  assert.equal(budget.planTotal({ ...plan, days: [days[0]] }), 60);
  assert.equal(budget.planTotal({ ...plan, days: [days[1]] }), 160);
  assert.equal(budget.planTotal({ ...plan, days: [...days], extras: [{ name: 'Судьи', amount: 40 }] }), 260);
  assert.equal(budget.dayCost(plan, 'training'), 510);
  assert.equal(budget.dayCost({ ...plan, goalies: 0 }, 'game'), 160, 'старый матч без дивизиона сохраняет резерв на тренера');
});

test('импорт сохраняет все события одной даты и их дивизионы', () => {
  const date = '2026-12-06';
  const days = [
    { date, type: 'game', division: 1 },
    { date, type: 'training' },
    { date, type: 'game', division: 2 },
    { date, type: 'game', division: 2 },
  ] as const;
  assert.deepEqual(budget.sortDays([...days]), days);
});

test('старый календарь восстанавливает обе игры выбранной даты по расписанию, новый сохраняет ручной выбор', () => {
  const date = '2026-12-06';
  const saved = {
    ...plan,
    days: [
      { date, type: 'game' as const },
      { date: '2026-12-07', type: 'training' as const },
    ],
  };
  const events = [1, 2].map((division) => ({ date, type: 'game' as const, division }));
  assert.deepEqual(budget.savedDays(saved, events), [...events, saved.days[1]]);
  assert.deepEqual(budget.savedDays({ ...saved, version: 2 }, events), saved.days);
});
