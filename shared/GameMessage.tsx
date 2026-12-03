import { useState } from 'react';
import { Send } from 'lucide-react';
import { api } from './api';
import { toast, useAction } from './ui';

/** Тренер/админ пишет игрокам игры — каждому, кто идёт, в личку. Можно и после опубликованных пятёрок. */
export function GameMessage({ eventId, going, onSent }: { eventId: number; going: number; onSent: () => unknown }) {
  const [text, setText] = useState('');
  const { busy, run } = useAction();
  const send = () =>
    run(async () => {
      const r = await api.post<{ sent: number }>(`/api/events/${eventId}/message`, { text });
      setText('');
      toast(`Отправлено в личку: ${r.sent} чел.`);
      await onSent();
    });
  return (
    <div className="form">
      <textarea
        className="input"
        rows={5}
        maxLength={1000}
        autoFocus
        value={text}
        placeholder="Сбор, форма, тактика, замены…"
        onChange={(e) => setText(e.target.value)}
      />
      <div className="muted small">Уйдёт в личку каждому, кто идёт на игру ({going} чел.), и останется в карточке игры. Пятёрки заново не рассылаются.</div>
      <button className="btn block" disabled={busy || !text.trim()} onClick={send}>
        <Send size={16} /> Отправить игрокам
      </button>
    </div>
  );
}
