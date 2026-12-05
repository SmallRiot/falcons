export type DayType = 'training' | 'game';
export type Day = { date: string; type: DayType; division?: number };
export type Extra = { name: string; amount: number };
export type BudgetPlan = {
  version?: 2;
  ice: number;
  flood: number;
  coach: number;
  goalie: number;
  goalies: number;
  days: Day[];
  extras: Extra[];
};

export const GOALIE_RATE = 30;
export const WIN_BONUS = 30;
export const DEFAULT_COACH_RATE = 100;

export function dayCost(p: BudgetPlan, type: DayType, division?: number) {
  if (type === 'training') return p.ice + p.flood + p.coach + GOALIE_RATE * p.goalies;
  // Матч без известного дивизиона планируем с запасом на тренера.
  return GOALIE_RATE + WIN_BONUS + (division === 1 ? 0 : p.coach);
}

export function planTotal(p: BudgetPlan) {
  return (
    p.days.reduce((sum, day) => sum + dayCost(p, day.type, day.division), 0) + p.extras.reduce((sum, x) => sum + (Number(x.amount) || 0), 0)
  );
}

export function sortDays(days: Day[]) {
  return [...days].sort((a, b) => a.date.localeCompare(b.date));
}

export function savedDays(plan: BudgetPlan, schedule: Day[]): Day[] {
  if (plan.version === 2) return plan.days;
  // В старом календаре была одна ячейка на дату. Восстанавливаем выбранные
  // матчи по расписанию, сохраняя вручную добавленные дни без совпадения.
  return sortDays(
    plan.days.flatMap((day) => {
      const matches = schedule.filter((event) => event.date === day.date && event.type === day.type);
      return matches.length ? matches : [day];
    }),
  );
}
