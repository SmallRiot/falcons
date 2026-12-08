import { t } from '@shared/i18n';
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, type EventDetail, type EventSummary } from '@shared/api';
import { DatesPicker } from '@shared/DatesPicker';
import { DEFAULT_LOCATION, fromLocalInput, plural, toLocalInput } from '@shared/format';
import { Segmented, Spinner, SquadPicker, toast, useAction, useApi, useMe } from '@shared/ui';

const LAST_KEY = 'falcons.lastEvent';

function nextWeekdayAt(h: number, m: number) {
  const d = new Date(Date.now() + 864e5);
  d.setUTCHours(h - 4, m, 0, 0);
  return d.toISOString();
}

export default function EventForm() {
  const { id } = useParams();
  const nav = useNavigate();
  const editing = !!id;
  const existing = useApi<EventDetail>(editing ? `/api/events/${id}` : null, [id]);
  const { busy, run } = useAction();
  const { me } = useMe();
  const [f, setF] = useState(() => {
    let last: { location?: string; capacity?: string; time?: string } = {};
    try {
      last = JSON.parse(localStorage.getItem(LAST_KEY) ?? '{}');
    } catch {
      /* нет хранилища */
    }
    return {
      type: 'training' as 'training' | 'game',
      title: '',
      when: toLocalInput(nextWeekdayAt(21, 30)),
      days: [] as string[],
      time: last.time ?? '21:30',
      duration_min: '',
      location: last.location || DEFAULT_LOCATION,
      capacity: last.capacity ?? '',
      notes: '',
      notify: true,
      squad_ids: [] as number[],
      score_us: '',
      score_them: '',
    };
  });

  useEffect(() => {
    const e = existing.data;
    if (!e) return;
    setF({
      type: e.type,
      title: e.title ?? '',
      when: toLocalInput(e.starts_at),
      days: [],
      time: toLocalInput(e.starts_at).slice(11, 16),
      duration_min: String(e.duration_min ?? ''),
      location: e.location ?? '',
      capacity: e.capacity ? String(e.capacity) : '',
      notes: e.notes ?? '',
      notify: false,
      squad_ids: e.squads.map((s) => s.id),
      score_us: e.score_us != null ? String(e.score_us) : '',
      score_them: e.score_them != null ? String(e.score_them) : '',
    });
  }, [existing.data]);

  const all = useApi<EventSummary[]>(editing ? null : '/api/events?all=1');
  const marked = (all.data ?? []).filter((e) => !e.cancelled).map((e) => toLocalInput(e.starts_at).slice(0, 10));

  if (editing && existing.loading) return <Spinner />;
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));

  const submit = () =>
    run(async () => {
      const body = {
        type: f.type,
        title: f.title,
        starts_at: editing ? fromLocalInput(f.when) : undefined,
        starts_at_list: editing ? undefined : f.days.map((d) => fromLocalInput(`${d}T${f.time}`)),
        duration_min: f.duration_min ? Number(f.duration_min) : null,
        location: f.location,
        capacity: f.capacity ? Number(f.capacity) : null,
        notes: f.notes,
        notify: f.notify,
        squad_ids: f.type === 'game' ? f.squad_ids : [],
        score_us: f.score_us === '' ? null : Number(f.score_us),
        score_them: f.score_them === '' ? null : Number(f.score_them),
      };
      try {
        localStorage.setItem(LAST_KEY, JSON.stringify({ location: f.location, capacity: f.capacity, time: f.time }));
      } catch {
        /* ок */
      }
      if (editing) {
        await api.patch(`/api/events/${id}`, body);
        nav(`/events/${id}`, { replace: true });
      } else {
        const r = await api.post<{ id: number; count: number; announced: number }>('/api/events', body);
        if (r.count > 1) {
          toast(
            t('Создано {0} {1}', r.count, plural(r.count, t('событие'), t('события'), t('событий'))) +
              (f.notify ? t(' · сразу в чат: {0}', r.announced) : ''),
          );
          nav('/events', { replace: true });
        } else nav(`/events/${r.id}`, { replace: true });
      }
    }, editing ? t('Сохранено') : f.days.length > 1 ? undefined : t('Создано'));

  return (
    <div className="page">
      <div className="page-head">
        <h1>{editing ? t('Редактирование') : t('Новое событие')}</h1>
      </div>
      <div className="card form">
        <Segmented
          value={f.type}
          onChange={(v) => set('type', v)}
          options={[
            ['training', t('🏒 Тренировка')],
            ['game', t('🥅 Игра')],
          ]}
        />
        {f.type === 'game' ? (
          <div className="field">
            <span>{t('Какой состав играет')}</span>
            <SquadPicker squads={me.squads ?? []} value={f.squad_ids} onChange={(v) => set('squad_ids', v)} />
            {!f.squad_ids.length && <span className="small" style={{ color: 'var(--warn)' }}>{t('Не выбран — игру увидят все')}</span>}
          </div>
        ) : (
          <div className="muted small">{t('Тренировки общие — их видят все составы.')}</div>
        )}
        {editing ? (
          <label className="field">
            <span>{t('Дата и время (Тбилиси)')}</span>
            <input className="input" type="datetime-local" value={f.when} onChange={(e) => set('when', e.target.value)} />
          </label>
        ) : (
          <>
            <div className="field">
              <span>{t('Дни · можно выбрать несколько, чтобы заложить наперёд')}</span>
              <DatesPicker value={f.days} onChange={(v) => set('days', v)} marked={marked} />
            </div>
            <label className="field">
              <span>{t('Время начала (Тбилиси)')}</span>
              <input className="input" type="time" value={f.time} onChange={(e) => set('time', e.target.value)} />
            </label>
          </>
        )}
        <label className="field">
          <span>{f.type === 'game' ? t('Соперник / турнир') : t('Название (необязательно)')}</span>
          <input
            className="input"
            value={f.title}
            placeholder={f.type === 'game' ? 'vs Tbilisi Wolves' : t('Например: катание + броски')}
            onChange={(e) => set('title', e.target.value)}
          />
        </label>
        <label className="field">
          <span>{t('Место')}</span>
          <input className="input" value={f.location === DEFAULT_LOCATION ? t(DEFAULT_LOCATION) : f.location} placeholder={t(DEFAULT_LOCATION)} onChange={(e) => set('location', e.target.value)} />
        </label>
        <div className="form-row">
          <label className="field">
            <span>{t('Длительность, мин')}</span>
            <input className="input" type="number" min={1} inputMode="numeric" placeholder={t('Необязательно')} value={f.duration_min} onChange={(e) => set('duration_min', e.target.value)} />
          </label>
          <label className="field">
            <span>{t('Лимит мест')}</span>
            <input className="input" inputMode="numeric" value={f.capacity} placeholder={t('без лимита')} onChange={(e) => set('capacity', e.target.value)} />
          </label>
        </div>
        {editing && f.type === 'game' && (
          <div className="form-row">
            <label className="field">
              <span>{t('Забили мы')}</span>
              <input className="input" inputMode="numeric" value={f.score_us} onChange={(e) => set('score_us', e.target.value.replace(/\D/g, ''))} />
            </label>
            <label className="field">
              <span>{t('Пропустили')}</span>
              <input className="input" inputMode="numeric" value={f.score_them} onChange={(e) => set('score_them', e.target.value.replace(/\D/g, ''))} />
            </label>
          </div>
        )}
        <label className="field">
          <span>{t('Заметка')}</span>
          <textarea className="input" value={f.notes} placeholder={t('Форма, что взять, сбор за 30 минут…')} onChange={(e) => set('notes', e.target.value)} />
        </label>
        {!editing && (
          <label className="check">
            <input type="checkbox" checked={f.notify} onChange={(e) => set('notify', e.target.checked)} />
            {f.type === 'training' ? t('Анонс в чат · тренировки на следующую неделю выходят в воскресенье с 19:00 по Тбилиси') : t('Анонс в чат · за 7 дней до игры')}
          </label>
        )}
      </div>
      <button className="btn block" disabled={busy || (editing ? !f.when : !f.days.length || !f.time)} onClick={submit}>
        {editing ? t('Сохранить') : f.days.length > 1 ? t('Создать {0} {1}', f.days.length, plural(f.days.length, t('событие'), t('события'), t('событий'))) : t('Создать и открыть запись')}
      </button>
    </div>
  );
}
