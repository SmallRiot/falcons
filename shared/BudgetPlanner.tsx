import { useEffect, useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { api, type Period, type Rates } from './api';
import { fmt } from './format';
import { Spinner, useAction, useApi } from './ui';

import { DEFAULT_COACH_RATE, GOALIE_RATE, WIN_BONUS, dayCost, savedDays, sortDays, planTotal, type BudgetPlan, type Day } from './budget';
export type { BudgetPlan } from './budget';
type BudgetData = { plan: BudgetPlan | null; prev: BudgetPlan | null; events: Day[]; budget: number };

const EMPTY: BudgetPlan = { ice: 0, flood: 0, coach: DEFAULT_COACH_RATE, goalie: GOALIE_RATE, goalies: 2, days: [], extras: [] };
const WD = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const pad = (n: number) => String(n).padStart(2, '0');

/**
 * Калькулятор бюджета месяца: цены за лёд, заливку, тренера и вратарей + дни тренировок и игр в календаре.
 * Сумма складывается по дням; «Сохранить» ставит её бюджетом месяца.
 */
export function BudgetPlanner({ period, onSaved }: { period: Period; onSaved: () => Promise<unknown> | void }) {
  const { data } = useApi<BudgetData>(`/api/admin/periods/${period.id}/budget`, [period.id]);
  const [p, setP] = useState<BudgetPlan | null>(null);
  const { busy, run } = useAction();

  useEffect(() => {
    if (!data || p) return;
    // новый месяц — цены из прошлого, дни из расписания
    const base = data.plan ?? (data.prev ? { ...data.prev, days: [], extras: data.prev.extras ?? [] } : EMPTY);
    setP({ ...EMPTY, ...base, version: 2, goalie: GOALIE_RATE, days: data.plan ? savedDays(data.plan, data.events) : sortDays(data.events) });
  }, [data, p]);

  const [selected, selectDate] = useState<string | null>(null);
  const [y, m] = period.month.split('-').map(Number);
  const cells = useMemo(() => {
    const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
    const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const out: (string | null)[] = [...Array(lead).fill(null), ...Array.from({ length: n }, (_, i) => `${period.month}-${pad(i + 1)}`)];
    while (out.length % 7) out.push(null);
    return out;
  }, [y, m, period.month]);

  if (!data || !p) return <Spinner />;
  const set = <K extends keyof BudgetPlan>(k: K, v: BudgetPlan[K]) => setP({ ...p, [k]: v });
  const num = (v: string) => Math.max(0, Number(v.replace(/[^\d.]/g, '')) || 0);
  const entries = (date: string) => p.days.filter((d) => d.date === date);
  const add = (type: Day['type'], division?: number) => {
    if (selected) set('days', sortDays([...p.days, { date: selected, type, division }]));
  };
  const label = (day: Day) => day.type === 'training' ? 'Тренировка' : day.division ? `Игра Д${day.division}` : 'Игра без дивизиона';
  const extras = p.extras.reduce((s, x) => s + (Number(x.amount) || 0), 0);
  const total = planTotal(p);
  const money = (k: 'ice' | 'flood' | 'coach', label: string) => (
    <label className="field">
      <span>{label}</span>
      <input className="input" inputMode="decimal" value={p[k] || ''} placeholder="0" onChange={(e) => set(k, num(e.target.value))} />
    </label>
  );

  return (
    <div className="form">
      <div className="form-row">
        {money('ice', 'Лёд за тренировку, ₾')}
        {money('flood', 'Заливка, ₾')}
      </div>
      <div className="form-row">
        {money('coach', 'Тренер за выход, ₾')}
        <div className="field"><span>Вратарю за выход</span><b>{GOALIE_RATE} ₾ + {WIN_BONUS} ₾ за победу</b></div>
      </div>
      <div className="form-row">
        <label className="field" style={{ maxWidth: 160 }}>
          <span>Вратарей на тренировку</span>
          <input className="input" inputMode="numeric" value={p.goalies} onChange={(e) => set('goalies', Math.min(4, Math.floor(num(e.target.value))))} />
        </label>
        <div className="field muted small" style={{ justifyContent: 'flex-end' }}>
          🏒 тренировка = {fmt.gel(dayCost(p, 'training'))}
          <br />
          🥅 Д1 = {fmt.gel(dayCost(p, 'game', 1))} · Д2 = {fmt.gel(dayCost(p, 'game', 2))}
        </div>
      </div>

      <div className="between">
        <b>Дни · {fmt.month(period.month)}</b>
        <div className="hstack" style={{ gap: 6 }}>
          <button type="button" className="btn ghost sm" onClick={() => set('days', sortDays(data.events))} title="Взять тренировки и игры месяца из расписания">
            Из расписания
          </button>
          {p.days.length > 0 && (
            <button type="button" className="btn ghost sm" onClick={() => set('days', [])}>
              Очистить
            </button>
          )}
        </div>
      </div>
      <div className="muted small">Выбери дату, чтобы добавить тренировку или игру. На каждую игру заложен один вратарь с бонусом за победу.</div>
      <div className="dp-grid">
        {WD.map((w) => (
          <div key={w} className="dp-wd">
            {w}
          </div>
        ))}
        {cells.map((c, i) =>
          c ? (
            <button type="button" key={c} className={`dp-day bp-day ${entries(c)[0]?.type ?? ''}`} aria-label={c} aria-pressed={selected === c} style={selected === c ? { outline: '2px solid var(--falcon)' } : undefined} onClick={() => selectDate(c)}>
              <span>{Number(c.slice(8))}</span>
              <em>{entries(c).length > 1 ? entries(c).length : entries(c)[0]?.type === 'training' ? '🏒' : entries(c).length ? '🥅' : ''}</em>
            </button>
          ) : (
            <span key={`e${i}`} />
          ),
        )}
      </div>

      {selected && (
        <div className="card tight vstack">
          <b>{fmt.dayLong(selected + 'T12:00:00Z')}</b>
          {p.days.map((d, index) => d.date === selected && (
            <div key={index} className="between">
              <span>{label(d)} · {fmt.gel(dayCost(p, d.type, d.division))}</span>
              <button type="button" className="icon-btn" aria-label={`Убрать: ${label(d)}`} onClick={() => set('days', p.days.filter((_, i) => i !== index))}><Trash2 size={16} /></button>
            </div>
          ))}
          <div className="hstack" style={{flexWrap:'wrap'}}>
            <button type="button" className="btn ghost sm" onClick={() => add('training')}>+ Тренировка</button>
            {[1, 2].map(div => <button type="button" key={div} className="btn ghost sm" onClick={() => add('game', div)}>+ Игра Д{div}</button>)}
          </div>
        </div>
      )}
      <b>Прочие расходы</b>
      {p.extras.map((x, i) => (
        <div key={i} className="hstack">
          <input
            className="input"
            placeholder="Судьи, взнос лиги, шайбы…"
            value={x.name}
            onChange={(e) => set('extras', p.extras.map((y, j) => (j === i ? { ...y, name: e.target.value } : y)))}
          />
          <input
            className="input"
            style={{ maxWidth: 110 }}
            inputMode="decimal"
            placeholder="₾"
            value={x.amount || ''}
            onChange={(e) => set('extras', p.extras.map((y, j) => (j === i ? { ...y, amount: num(e.target.value) } : y)))}
          />
          <button type="button" className="icon-btn" aria-label="Убрать" onClick={() => set('extras', p.extras.filter((_, j) => j !== i))}>
            <Trash2 size={16} />
          </button>
        </div>
      ))}
      <button type="button" className="btn ghost sm" style={{ alignSelf: 'flex-start' }} onClick={() => set('extras', [...p.extras, { name: '', amount: 0 }])}>
        <Plus size={16} /> Расход
      </button>

      <div className="card tight">
        {[...new Set(p.days.map(day => day.type === 'training' ? 'training' : day.division ?? 0))].map(group => {
          const rows = p.days.filter(d => group === 'training' ? d.type === 'training' : d.type === 'game' && (d.division ?? 0) === group);
          if (!rows.length) return null;
          const price = dayCost(p, rows[0].type, rows[0].division);
          return <div key={group} className="kv"><span>{label(rows[0])} · {rows.length} × {fmt.gel(price)}</span><b>{fmt.gel(rows.length * price)}</b></div>;
        })}
        {extras > 0 && (
          <div className="kv">
            <span>Прочее</span>
            <b className="num">{fmt.gel(extras)}</b>
          </div>
        )}
        <div className="kv" style={{ fontSize: 18 }}>
          <span>Бюджет месяца</span>
          <b className="num">{fmt.gel(total)}</b>
        </div>
        {data.budget !== total && <div className="muted small">Сейчас стоит {fmt.gel(data.budget)}.</div>}
      </div>

      {p.days.length > 0 && (
        <details>
          <summary className="muted small" style={{ cursor: 'pointer' }}>
            По дням
          </summary>
          <div className="card tight" style={{ marginTop: 6 }}>
            {p.days.map((d, i) => (
              <div key={i} className="kv">
                <span>
                  {label(d)} · {fmt.day(`${d.date}T12:00:00Z`)}
                </span>
                <span className="num">{fmt.gel(dayCost(p, d.type, d.division))}</span>
              </div>
            ))}
          </div>
        </details>
      )}

      <button
        className="btn block"
        disabled={busy || total <= 0}
        onClick={() =>
          run(async () => {
            await api.put(`/api/admin/periods/${period.id}/budget`, { plan: p, budget: total });
            await onSaved();
          }, `Бюджет ${fmt.gel(total)} сохранён`)
        }
      >
        Сохранить · бюджет {fmt.gel(total)}
      </button>
    </div>
  );
}

/**
 * Итоговые суммы взноса: расчёт из бюджета и голосов + три окошка руками (круглые, с запасом на риски).
 * Пусто — берём расчёт. Эти суммы бот разошлёт при старте сбора.
 */
export function FinalRates({ period, rates, onSaved }: { period: Period; rates: Rates; onSaved: () => Promise<unknown> | void }) {
  const init = () => ({
    full: period.manual_full != null ? String(period.manual_full) : '',
    partial: period.manual_partial != null ? String(period.manual_partial) : '',
    donation: String(period.donation_amount),
  });
  const [f, setF] = useState(init);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setF(init()), [period.id, period.manual_full, period.manual_partial, period.donation_amount]);
  const { busy, run } = useAction();
  const calcFull = rates.calcFull ?? rates.full;
  const calcPartial = rates.calcPartial ?? rates.partial;
  const dirty = JSON.stringify(f) !== JSON.stringify(init());
  const clean = (v: string) => v.replace(/[^\d]/g, '');
  const save = (body: Record<string, unknown>, ok: string) =>
    run(async () => {
      await api.patch(`/api/admin/periods/${period.id}`, body);
      await onSaved();
    }, ok);

  return (
    <div className="vstack" style={{ gap: 8 }}>
      <div className="small">
        <span className="muted">По расчёту (бюджет {fmt.gel(period.budget)}, голоса {rates.nFull} / {rates.nPartial} / {rates.nDonation}):</span> полный{' '}
        <b>{fmt.gel(calcFull)}</b>, частичный <b>{fmt.gel(calcPartial)}</b> ({Math.round(period.partial_ratio * 100)}%), донат <b>{fmt.gel(period.donation_amount)}</b>
      </div>
      <div className="form-row">
        <label className="field">
          <span>Полный, ₾</span>
          <input className="input" inputMode="numeric" placeholder={String(calcFull)} value={f.full} onChange={(e) => setF({ ...f, full: clean(e.target.value) })} />
        </label>
        <label className="field">
          <span>Частичный, ₾</span>
          <input
            className="input"
            inputMode="numeric"
            placeholder={f.full ? String(Math.ceil((Number(f.full) * period.partial_ratio) / 5) * 5) : String(calcPartial)}
            value={f.partial}
            onChange={(e) => setF({ ...f, partial: clean(e.target.value) })}
          />
        </label>
        <label className="field">
          <span>Донат, ₾</span>
          <input className="input" inputMode="numeric" value={f.donation} onChange={(e) => setF({ ...f, donation: clean(e.target.value) })} />
        </label>
      </div>
      <div className="muted small">
        Впиши круглые суммы с запасом на риски (долги, кто отметился и непонятно, как себя поведёт). Пусто — по расчёту. Именно эти суммы бот разошлёт при старте сбора.
      </div>
      <div className="btn-row">
        {rates.manual && (
          <button className="btn ghost sm" disabled={busy} onClick={() => save({ manual_full: null, manual_partial: null }, 'Вернули расчёт')}>
            Вернуть расчёт
          </button>
        )}
        <button
          className="btn sm"
          disabled={busy || !dirty || !f.donation}
          onClick={() =>
            save({ manual_full: f.full === '' ? null : Number(f.full), manual_partial: f.partial === '' ? null : Number(f.partial), donation_amount: Number(f.donation) }, 'Суммы сохранены')
          }
        >
          Сохранить суммы
        </button>
      </div>
      {rates.manual && (
        <div className="small">
          Итог: полный <b>{fmt.gel(rates.full)}</b>, частичный <b>{fmt.gel(rates.partial)}</b>, донат <b>{fmt.gel(rates.donation)}</b> — соберём {fmt.gel(rates.total)} из {fmt.gel(period.budget)} по текущим голосам.
        </div>
      )}
    </div>
  );
}
