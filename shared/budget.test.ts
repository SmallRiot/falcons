import test from 'node:test';
import assert from 'node:assert/strict';
import { dayCost, mergeDays, planTotal, type BudgetPlan } from './budget.ts';

const plan: BudgetPlan = { ice: 300, flood: 50, coach: 100, goalie: 50, goalies: 2, days: [], extras: [] };

test('тренировка: лёд + заливка + тренер + вратари; игра: только тренер и вратари', () => {
  assert.equal(dayCost(plan, 'training'), 300 + 50 + 100 + 2 * 50);
  assert.equal(dayCost(plan, 'game'), 100 + 2 * 50);
  assert.equal(dayCost({ ...plan, goalies: 1 }, 'game'), 150);
});

test('бюджет месяца = сумма по дням + прочие расходы', () => {
  const p: BudgetPlan = {
    ...plan,
    days: [
      { date: '2030-01-05', type: 'training' },
      { date: '2030-01-07', type: 'training' },
      { date: '2030-01-12', type: 'game' },
    ],
    extras: [{ name: 'Судьи', amount: 200 }, { name: '', amount: 0 }],
  };
  assert.equal(planTotal(p), 2 * 550 + 200 + 200);
  assert.equal(planTotal({ ...plan }), 0);
});

test('дни из расписания: один день — одна запись, игра и тренировка в один день — считаем игрой, по порядку', () => {
  assert.deepEqual(
    mergeDays([
      { date: '2030-01-12', type: 'training' },
      { date: '2030-01-05', type: 'training' },
      { date: '2030-01-12', type: 'game' },
      { date: '2030-01-05', type: 'training' },
    ]),
    [
      { date: '2030-01-05', type: 'training' },
      { date: '2030-01-12', type: 'game' },
    ],
  );
});
