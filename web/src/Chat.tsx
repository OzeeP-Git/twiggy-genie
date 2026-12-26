import { useEffect, useRef, useState } from 'react';
import { api, streamChat, type Cart, type Order, type Part } from './api.ts';
import { Icon, Notice, Options, Slip, Trace, Tracker } from './ui.tsx';
import { canListen, canSpeak, speak, useMicrophone } from './voice.ts';

interface Message { id: string; role: 'user' | 'assistant'; text: string; parts: Part[]; running?: string | null }
/** The thing to say yes to comes before the things to choose instead. */
const rank = (p: Part) => ['order', 'preview', 'options', 'chips'].indexOf(p.type);
interface Suggestion { suggestion: { reason: string; ask: string; dishes: { dish_id: string; name: string; price: number; restaurant_name: string }[] }; usual: { restaurant_name: string; items: { name: string; quantity: number }[] } | null }

export function Chat({ name, orders, onCart, ask, onAsked }: { name: string; orders: Record<string, Order>; onCart: (c: Cart) => void; ask: string | null; onAsked: () => void }) {
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [talk, setTalk] = useState(() => localStorage.getItem('twiggy.talk') === 'yes');
  const [lang, setLang] = useState(() => localStorage.getItem('twiggy.lang') ?? 'en-IN');
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const mic = useMicrophone(lang, (text) => { setTalk(true); void send(text, true); });

  useEffect(() => {
    api('/api/chat').then((r) => setMessages(r.messages.map((m: any) => ({ id: String(m.id), role: m.role, text: m.content, parts: m.parts })))).catch((e) => { setMessages([]); setProblem(e.message); });
    api<Suggestion>('/api/suggestions').then(setSuggestion).catch(() => {});
  }, []);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }, [messages]);
  useEffect(() => { localStorage.setItem('twiggy.talk', talk ? 'yes' : 'no'); localStorage.setItem('twiggy.lang', lang); if (!talk) window.speechSynthesis?.cancel(); }, [talk, lang]);
  useEffect(() => { if (ask && messages && !busy) { onAsked(); void send(ask); } }, [ask, messages, busy]);

  async function send(raw: string, spoken = false) {
    const text = raw.trim();
    if (!text || busy) return;
    const id = crypto.randomUUID();
    let reply = '';
    const update = (f: (m: Message) => Message) => setMessages((all) => (all ?? []).map((m) => (m.id === id ? f(m) : m)));
    setBusy(true); setProblem(null); setDraft('');
    setMessages((all) => [...(all ?? []), { id: `${id}-u`, role: 'user', text, parts: [] }, { id, role: 'assistant', text: '', parts: [], running: '' }]);
    try {
      await streamChat(text, (e) => {
        if (e.type === 'text') { reply += e.delta; update((m) => ({ ...m, text: m.text + e.delta, running: null })); }
        else if (e.type === 'tool_start') update((m) => ({ ...m, running: e.name }));
        else if (e.type === 'cart') onCart(e.cart);
        else update((m) => ({ ...m, parts: [...m.parts, e], running: null }));
      });
      update((m) => ({ ...m, running: null }));
      if (talk || spoken) speak(reply, lang);
    } catch (error) {
      setProblem((error as Error).message);
      setMessages((all) => (all ?? []).filter((m) => m.id !== id || m.text || m.parts.length).map((m) => ({ ...m, running: null })));
    } finally { setBusy(false); input.current?.focus({ preventScroll: true }); }
  }

  const reset = async () => { await api('/api/chat/reset', { method: 'POST' }); setMessages([]); };
  const last = messages?.at(-1);
  const waiting = messages === null;

  return (
    <main className="chat">
      <div className="thread" role="log" aria-label="Conversation with Genie">
        {!waiting && messages.length === 0 && (
          <div className="welcome">
            <h1>What are you hungry for, {name.split(' ')[0]}?</h1>
            <p>Say it any way you like. Genie finds it, checks it against your diet and allergies, and asks before ordering.</p>
            {suggestion && suggestion.suggestion.dishes.length > 0 && (
              <button className="idea" onClick={() => send(suggestion.suggestion.ask)}>
                <strong>{suggestion.suggestion.reason}</strong>
                <span>{suggestion.suggestion.dishes.map((d) => d.name).join(', ')}</span>
              </button>
            )}
            <div className="chips">
              {suggestion?.usual && <button onClick={() => send('My usual')}>My usual from {suggestion.usual.restaurant_name}</button>}
              {['Something spicy under ₹300 in 30 minutes', 'A light lunch', 'Kuch meetha mangwa do', 'Dinner for two under ₹800'].map((t) => <button key={t} onClick={() => send(t)}>{t}</button>)}
            </div>
          </div>
        )}
        {messages?.map((m) => {
          const active = m === last && !busy;
          if (m.role === 'user') return <p key={m.id} className="mine">{m.text}</p>;
          return (
            <article key={m.id} className="genie">
              <Trace tools={m.parts.filter((p) => p.type === 'tool')} running={m.running ?? null} />
              {m.running === '' && <p className="thinking" aria-label="Genie is thinking"><i /><i /><i /></p>}
              {m.text && <div className="say">{m.text.split(/\n{2,}/).map((t, i) => <p key={i}>{t}</p>)}</div>}
              {m.parts.filter((p) => p.type !== 'tool').sort((a, b) => rank(a) - rank(b)).map((p, i) => (
                p.type === 'preview' ? <Slip key={i} preview={p.preview} active={active} onAnswer={send} />
                  : p.type === 'options' ? <Options key={i} options={p.options} active={active} instead={m.parts.some((x) => x.type === 'preview')} onPick={send} />
                    : p.type === 'order' ? <Tracker key={i} order={orders[p.order.order_id] ?? p.order} />
                      : active && <div key={i} className="chips">{p.chips.map((c) => <button key={c} onClick={() => send(c)}>{c}</button>)}</div>
              ))}
            </article>
          );
        })}
        <div ref={end} />
      </div>

      <div className="composer">
        {(problem || mic.problem) && <Notice>{problem ?? mic.problem}</Notice>}
        <form onSubmit={(e) => { e.preventDefault(); void send(draft); }}>
          <textarea ref={input} rows={1} value={mic.listening ? mic.heard : draft} maxLength={1000} readOnly={mic.listening} autoFocus
            placeholder={mic.listening ? 'Listening…' : 'What do you feel like eating?'} aria-label="Message to Genie"
            onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(draft); } }} />
          {canListen && <button type="button" className={`round ${mic.listening ? 'live' : ''}`} onClick={mic.listening ? mic.stop : mic.start} disabled={busy} aria-label={mic.listening ? 'Stop listening' : 'Talk to Genie'}><Icon name="mic" /></button>}
          <button className="round primary" disabled={busy || !draft.trim()} aria-label="Send"><Icon name="send" /></button>
        </form>
        <div className="under">
          {canSpeak && <button className="link" onClick={() => setTalk(!talk)} aria-pressed={talk}><Icon name={talk ? 'sound' : 'mute'} />{talk ? 'Reading replies aloud' : 'Replies are silent'}</button>}
          {canListen && <button className="link" onClick={() => setLang(lang === 'en-IN' ? 'hi-IN' : 'en-IN')}>Voice: {lang === 'en-IN' ? 'English and Hinglish' : 'हिन्दी'}</button>}
          {messages && messages.length > 0 && <button className="link" onClick={reset} disabled={busy}>New chat</button>}
        </div>
      </div>
    </main>
  );
}
