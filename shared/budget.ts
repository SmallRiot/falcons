/** Калькулятор бюджета месяца — чистые функции (тесты: budget.test.ts). */
export type DayType = 'training' | 'game';
export type Day = { date: string; type: DayType };
export type Extra = { name: string; amount: number };
/** План месяца: цены за выход и дни. Хранится у месяца JSON-ом. */
export type BudgetPlan = { ice: number; flood: number; coach: number; goalie: number; goalies: number; days: Day[]; extras: Extra[] };

/** Тренировка: лёд + заливка + тренер + вратари. Игра: тренер + вратари (лёд на играх не наш). */
export function dayCost(p: BudgetPlan, type: DayType) {
  const people = p.coach + p.goalie * p.goalies;
  return type === 'training' ? p.ice + p.flood + people : people;
}

export function planTotal(p: BudgetPlan) {
  return p.days.reduce((s, d) => s + dayCost(p, d.type), 0) + p.extras.reduce((s, x) => s + (Number(x.amount) || 0), 0);
}

/** Дни из расписания: по одному на дату; игра и тренировка в один день — считаем игрой (тренеру и вратарям платим раз). */
export function mergeDays(days: Day[]): Day[] {
  const m = new Map<string, DayType>();
  for (const d of days) m.set(d.date, m.get(d.date) === 'game' ? 'game' : d.type);
  return [...m.entries()].map(([date, type]) => ({ date, type })).sort((a, b) => a.date.localeCompare(b.date));
}
