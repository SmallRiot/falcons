import { useMemo, useState } from 'react';
import { Check, Search, UserPlus, X } from 'lucide-react';
import { api, type PublicUser } from './api';
import { GuestAdd } from './GuestAdd';
import { Avatar, Nick, Spinner, toastErr, useApi, UserTags } from './ui';

type Row = { user: PublicUser; status: string; attended: number | null; present: boolean };
type Data = { started: boolean; people: Row[]; candidates: PublicUser[] };

/**
 * После тренировки/игры тренер (или админ) отмечает, кто реально был:
 * записался и не пришёл, пришёл без записи, гости. Отсюда честная посещаемость.
 */
export function AttendanceMark({ eventId, onChange }: { eventId: number; onChange?: () => unknown }) {
  const { data, reload } = useApi<Data>(`/api/events/${eventId}/attendance`, [eventId]);
  const [q, setQ] = useState('');
  const [guest, setGuest] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);

  const found = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return [];
    return (data?.candidates ?? []).filter((u) => `${u.name} ${u.username ?? ''} ${u.number ?? ''}`.toLowerCase().includes(s)).slice(0, 8);
  }, [q, data]);

  if (!data) return <Spinner />;
  const mark = async (uid: number, present: boolean) => {
    setBusyId(uid);
    try {
      await api.put('/api/console/attendance', { event_id: eventId, user_id: uid, present });
      await reload();
      onChange?.();
    } catch (e) {
      toastErr(e);
    } finally {
      setBusyId(null);
    }
  };
  const was = data.people.filter((p) => p.present).length;
  const walkIns = data.people.filter((p) => p.present && p.status !== 'in').length;
  const noShows = data.people.filter((p) => !p.present && p.status === 'in').length;

  return (
    <div className="vstack" style={{ gap: 10 }}>
      <div className="small">
        На льду: <b>{was}</b>
        {walkIns ? <> · без записи: <b>{walkIns}</b></> : null}
        {noShows ? <> · записались и не пришли: <b>{noShows}</b></> : null}
      </div>
      {!data.started && <div className="alert warn"><div className="body">Событие ещё не началось — отмечай после.</div></div>}

      <div className="list">
        {data.people.map((p) => (
          <div key={p.user.id} className="row" style={{ opacity: p.present ? 1 : 0.55 }}>
            <Avatar user={p.user} size="sm" />
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="title">
                <Nick user={p.user} text={p.user.name} />
              </div>
              <div className="meta hstack" style={{ gap: 6, flexWrap: 'wrap' }}>
                <span>{p.status === 'in' ? 'записался' : 'без записи'}</span>
                <UserTags user={p.user} compact />
              </div>
            </div>
            <div className="hstack" style={{ gap: 4 }}>
              <button
                className={`chip ${p.attended === 1 ? 'ok' : ''}`}
                style={{ border: 0, height: 32, padding: '0 10px' }}
                disabled={busyId === p.user.id || p.attended === 1}
                onClick={() => mark(p.user.id, true)}
              >
                <Check size={14} /> был
              </button>
              <button
                className={`chip ${p.attended === 0 ? 'bad' : ''}`}
                style={{ border: 0, height: 32, padding: '0 10px' }}
                disabled={busyId === p.user.id || p.attended === 0}
                onClick={() => mark(p.user.id, false)}
              >
                <X size={14} /> нет
              </button>
            </div>
          </div>
        ))}
        {!data.people.length && <div className="muted small">Никто не записывался — добавь, кто пришёл.</div>}
      </div>

      <b>Пришёл без записи</b>
      <div style={{ position: 'relative' }}>
        <Search size={16} style={{ position: 'absolute', left: 12, top: 13, color: 'var(--muted)' }} />
        <input className="input" style={{ paddingLeft: 36 }} placeholder="Имя, ник или номер" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {found.length > 0 && (
        <div className="list">
          {found.map((u) => (
            <button
              key={u.id}
              className="row"
              style={{ width: '100%', textAlign: 'left' }}
              disabled={busyId === u.id}
              onClick={async () => {
                await mark(u.id, true);
                setQ('');
              }}
            >
              <Avatar user={u} size="sm" />
              <div className="grow">
                <div className="title">{u.name}</div>
                <div className="meta">
                  <UserTags user={u} compact />
                </div>
              </div>
              <span className="chip ok">
                <Check size={14} /> был
              </span>
            </button>
          ))}
        </div>
      )}
      {q.trim() && !found.length && <div className="muted small">Не нашли — если это гость без Telegram, добавь ниже.</div>}

      {guest ? (
        <div className="card">
          <GuestAdd
            eventId={eventId}
            already={data.people.map((p) => p.user.id)}
            onAdded={async () => {
              await reload();
              onChange?.();
            }}
          />
        </div>
      ) : (
        <button className="btn ghost sm" style={{ alignSelf: 'flex-start' }} onClick={() => setGuest(true)}>
          <UserPlus size={16} /> Гость без Telegram
        </button>
      )}
    </div>
  );
}
