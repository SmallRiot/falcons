import { useMemo, useState } from 'react';
import { Plus, Search } from 'lucide-react';
import { api, type PublicUser } from './api';
import { Avatar, Nick, Spinner, toast, toastErr, useApi, UserTags } from './ui';

type Data = { candidates: PublicUser[] };

/**
 * Тренер/админ записывает игрока на событие сам — до начала или задним числом.
 * Игрок получает сообщение с «Иду / Не иду», гость по Telegram — оплату за выход.
 */
export function PlayerAdd({ eventId, onAdded }: { eventId: number; onAdded: () => unknown }) {
  const { data, reload } = useApi<Data>(`/api/events/${eventId}/attendance`, [eventId]);
  const [q, setQ] = useState('');
  const [busyId, setBusyId] = useState<number | null>(null);
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (data?.candidates ?? []).filter((u) => !s || `${u.name} ${u.username ?? ''} ${u.number ?? ''}`.toLowerCase().includes(s)).slice(0, s ? 30 : 12);
  }, [q, data]);
  if (!data) return <Spinner />;

  const add = async (u: PublicUser) => {
    setBusyId(u.id);
    try {
      await api.post(`/api/events/${eventId}/players`, { user_id: u.id });
      toast(`${u.first_name} записан`);
      setQ('');
      await reload();
      await onAdded();
    } catch (e) {
      toastErr(e);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="vstack" style={{ gap: 10 }}>
      <div style={{ position: 'relative' }}>
        <Search size={16} style={{ position: 'absolute', left: 12, top: 13, color: 'var(--muted)' }} />
        <input className="input" style={{ paddingLeft: 36 }} autoFocus placeholder="Имя, ник или номер" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="list">
        {list.map((u) => (
          <button key={u.id} className="row" style={{ width: '100%', textAlign: 'left' }} disabled={busyId === u.id} onClick={() => add(u)}>
            <Avatar user={u} size="sm" />
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="title">
                <Nick user={u} text={u.name} />
              </div>
              <div className="meta">
                <UserTags user={u} compact />
              </div>
            </div>
            <span className="chip info">
              <Plus size={14} /> записать
            </span>
          </button>
        ))}
        {!list.length && <div className="muted small">{q.trim() ? 'Никого не нашли — гостя без Telegram добавь кнопкой «Гость».' : 'Все уже записаны'}</div>}
      </div>
      <div className="muted small">Игроку придёт сообщение с «Иду / Не иду». Долг по взносам не мешает — решение за тобой.</div>
    </div>
  );
}
