import { t } from './i18n';
import { useSearchParams } from 'react-router-dom';
import { useState } from 'react';
import { api } from './api';
import { fmt } from './format';
import { rosterName, compareRoster } from './roster';
import { FilePick, ProofImage, Spinner, useAction, useApi, useMe } from './ui';

type Settings = { coach: number | null; coachRate: number; goalies: number[] };
type Candidate = { id: number; first_name: string; last_name: string | null; position: string; roles: string; status: string };
type Entry = {
  eventId: number;
  starts_at: string;
  title: string | null;
  type: string;
  division: number | null;
  base: number;
  bonus: number;
};
type Payment = { id: number; amount: number; paidAt: string; proof: string | null };
type Row = {
  userId: number;
  name: string;
  kind: string;
  earned: number;
  paid: number;
  balance: number;
  entries: Entry[];
  payments: Payment[];
};
type Data = {
  rows: Row[];
  settings?: Settings;
  previous?: Settings;
  candidates?: Candidate[];
  conflicts?: { eventId: number; starts_at: string; title: string | null; choices: number[]; chosen: number | null }[];
};

export function Honoraria({ desktop = false }: { desktop?: boolean }) {
  const { me } = useMe();
  const [params, setParams] = useSearchParams();
  const requested = params.get('month') ?? '';
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(requested) ? requested : new Date(Date.now() + 4 * 3600e3).toISOString().slice(0, 7);
  return (
    <div className={desktop ? 'cpage' : 'page'}>
      <div className={desktop ? 'c-head' : 'page-head'}>
        <h1>{me.user.canManageHonoraria ? t('Гонорары') : t('Мои гонорары')}</h1>
      </div>
      <label className="field">
        <span>{t('Расчётный месяц')}</span>
        <input
          className="input"
          type="month"
          value={month}
          onChange={(e) => {
            if (e.target.value) setParams({ month: e.target.value }, { replace: true });
          }}
        />
      </label>
      <Month key={month} month={month} />
    </div>
  );
}

function Month({ month }: { month: string }) {
  const url = '/api/honoraria/' + month;
  const { data, reload, error } = useApi<Data>(url);
  const { busy, run } = useAction();
  if (error) return <div className="alert warn">{error}</div>;
  if (!data) return <Spinner />;
  const { settings, previous, conflicts, candidates = [] } = data;
  return (
    <div className="vstack">
      {settings && (
        <Recipients
          key={JSON.stringify(settings)}
          settings={settings}
          previous={previous}
          candidates={candidates}
          save={async (next) => {
            await api.put(url + '/recipients', next);
            await reload();
          }}
        />
      )}
      {conflicts?.map((g) => (
        <label key={g.eventId} className="field card tight">
          <span>
            {fmt.day(g.starts_at)} · {g.title || t('Игра')} · {t('кому начислить за ворота?')}
          </span>
          <select
            className="input"
            value={g.choices.includes(g.chosen ?? 0) ? g.chosen! : ''}
            disabled={busy}
            onChange={(e) => {
              const userId = Number(e.target.value);
              void run(async () => {
                await api.put(url + '/game-goalie', { eventId: g.eventId, userId });
                await reload();
              });
            }}
          >
            <option value="" disabled>
              {t('Выберите одного вратаря')}
            </option>
            {g.choices.map((id) => (
              <option key={id} value={id}>
                {data.rows.find((r) => r.userId === id)?.name}
              </option>
            ))}
          </select>
        </label>
      ))}
      {data.rows.length === 0 && (
        <div className="card muted">{settings ? t('Выберите получателей на этот месяц.') : t('За этот месяц начислений нет.')}</div>
      )}
      {data.rows.map((row) => (
        <Person key={row.userId} row={row} canRecordPayment={!!settings} url={url} reload={reload} />
      ))}
    </div>
  );
}

function Recipients({
  settings,
  previous,
  candidates,
  save,
}: {
  settings: Settings;
  previous?: Settings;
  candidates: Candidate[];
  save: (settings: Settings) => Promise<void>;
}) {
  const [draft, setDraft] = useState(settings);
  const { busy, run } = useAction();
  const sorted = [...candidates].sort(compareRoster);
  const coaches = sorted.filter((u) => (u.status === 'active' && u.roles.split(',').includes('coach')) || u.id === settings.coach);
  const goalies = sorted.filter((u) => u.position === 'G' || settings.goalies.includes(u.id));
  return (
    <details className="card tight" open={settings.coach == null && !settings.goalies.length ? true : undefined}>
      <summary>{t('Получатели и ставка тренера')}</summary>
      <div className="form" style={{ marginTop: 12 }}>
        {previous && (
          <button className="btn ghost sm" onClick={() => setDraft(previous)}>
            {t('Взять из прошлого месяца')}
          </button>
        )}
        <label className="field">
          <span>{t('Оплачиваемый тренер')}</span>
          <select
            className="input"
            value={draft.coach ?? ''}
            onChange={(e) => setDraft({ ...draft, coach: Number(e.target.value) || null })}
          >
            <option value="">{t('Не выбран')}</option>
            {coaches.map((u) => (
              <option key={u.id} value={u.id}>
                {rosterName(u)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{t('За тренировку или игру Д2, ₾')}</span>
          <input
            className="input"
            type="number"
            min="0"
            step="1"
            value={draft.coachRate}
            onChange={(e) => setDraft({ ...draft, coachRate: Number(e.target.value) })}
          />
        </label>
        <b>{t('Оплачиваемые вратари')}</b>
        <div className="muted small">
          {t('30 ₾ за выход и ещё 30 ₾ за победу в игре. Суммы вратарей видны администраторам.')}
        </div>
        {goalies.map((u) => (
          <label key={u.id} className="hstack">
            <input
              type="checkbox"
              checked={draft.goalies.includes(u.id)}
              onChange={(e) =>
                setDraft({ ...draft, goalies: e.target.checked ? [...draft.goalies, u.id] : draft.goalies.filter((id) => id !== u.id) })
              }
            />
            {rosterName(u)}
          </label>
        ))}
        <button
          className="btn"
          disabled={busy || JSON.stringify(draft) === JSON.stringify(settings)}
          onClick={() => run(() => save(draft), t('Получатели сохранены'))}
        >
          {t('Сохранить на месяц')}
        </button>
      </div>
    </details>
  );
}

function Person({ row, canRecordPayment, url, reload }: { row: Row; canRecordPayment: boolean; url: string; reload: () => Promise<void> }) {
  const [paying, setPaying] = useState(false);
  return (
    <section className="card vstack">
      <div>
        <b>{row.name}</b>
        <div className="muted small">{row.kind === 'coach' ? t('Тренер') : t('Вратарь')}</div>
      </div>
      <div className="kv">
        <span>{t('Начислено')}</span>
        <b>{fmt.gel(row.earned)}</b>
      </div>
      <div className="kv">
        <span>{t('Выплачено')}</span>
        <b>{fmt.gel(row.paid)}</b>
      </div>
      <div className="kv">
        <span>{row.balance < 0 ? t('Переплата') : t('К выплате')}</span>
        <b>{fmt.gel(Math.abs(row.balance))}</b>
      </div>
      <details>
        <summary>
          {t('Выходы')} · {row.entries.length}
        </summary>
        {!row.entries.length && <p className="muted small">{t('После начала события выход считается по записи «Иду». Посещаемость можно исправить задним числом.')}</p>}
        {row.entries.map((v) => (
          <div className="kv" key={v.eventId}>
            <span>
              {fmt.day(v.starts_at)}, {fmt.time(v.starts_at)} · {v.title || (v.type === 'game' ? t('Игра') : t('Тренировка'))}
              {v.type === 'game' && v.division ? ' · Д' + v.division : ''}
            </span>
            <span>
              {fmt.gel(v.base)}
              {v.bonus ? ' + ' + fmt.gel(v.bonus) + ' ' + t('за победу') : ''}
            </span>
          </div>
        ))}
      </details>
      {!!row.payments.length && (
        <details>
          <summary>
            {t('Переводы')} · {row.payments.length}
          </summary>
          {row.payments.map((p) => (
            <div className="vstack" key={p.id}>
              <div className="kv">
                <span>
                  {fmt.day(p.paidAt)}, {fmt.time(p.paidAt)}
                </span>
                <b>{fmt.gel(p.amount)}</b>
              </div>
              {p.proof && (
                <details>
                  <summary>{t('Чек перевода')}</summary>
                  <ProofImage name={p.proof} />
                </details>
              )}
            </div>
          ))}
        </details>
      )}
      {canRecordPayment &&
        row.balance > 0 &&
        (paying ? (
          <Pay row={row} url={url} close={() => setPaying(false)} reload={reload} />
        ) : (
          <button className="btn secondary" onClick={() => setPaying(true)}>
            {t('Записать выплату')}
          </button>
        ))}
    </section>
  );
}

function Pay({ row, url, close, reload }: { row: Row; url: string; close: () => void; reload: () => Promise<void> }) {
  const [amount, setAmount] = useState(String(row.balance));
  const [file, setFile] = useState<File | null>(null);
  const [key] = useState(() => crypto.randomUUID());
  const { busy, run } = useAction();
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          const form = new FormData();
          form.set('userId', String(row.userId));
          form.set('amount', amount);
          form.set('key', key);
          if (file) form.set('proof', file);
          await api.post(url + '/payments', form);
          await reload();
          close();
        }, t('Выплата записана'));
      }}
    >
      <label className="field">
        <span>{t('Переведено, ₾')}</span>
        <input
          required
          type="number"
          min="1"
          max={row.balance}
          step="1"
          className="input"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
      </label>
      <FilePick file={file} onChange={setFile} label={t('Прикрепить чек (по желанию)')} />
      <div className="btn-row">
        <button type="button" className="btn ghost" disabled={busy} onClick={close}>
          {t('Отмена')}
        </button>
        <button className="btn" disabled={busy}>
          {t('Сохранить выплату')}
        </button>
      </div>
    </form>
  );
}
