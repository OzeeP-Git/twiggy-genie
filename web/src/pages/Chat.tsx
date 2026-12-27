import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { api, messageOf, streamChat, type Cart, type Order, type Part, type ToolPart } from '../api.ts';
import { Options, Plans } from '../parts/Choices.tsx';
import { Food } from '../parts/food.tsx';
import { Cautions, Slip } from '../parts/Slip.tsx';
import { Trace } from '../parts/Trace.tsx';
import { Tracker } from '../parts/Tracker.tsx';
import { Boundary, Icon, Notice } from '../parts/ui.tsx';
import { canListen, canSpeak, LANGUAGES, Speaker, useMicrophone } from '../voice.ts';

interface Message {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  parts: Part[];
  /** The tool at work, '' while thinking, null when done. */
  running: string | null;
}
interface Welcome {
  suggestion: { reason: string; ask: string; dishes: { dish_id: string; name: string }[] };
  usual: { restaurant_name: string } | null;
}
/** The thing to say yes to comes before the things to choose instead. */
const ORDER = ['order', 'preview', 'plans', 'options', 'chips'];
const EXAMPLES = [
  'Something spicy under ₹300 in 30 minutes',
  'Dinner for four, one of us is Jain',
  'Kuch meetha mangwa do',
  'A light lunch',
];
const remembered = (key: string, fallback: string) => localStorage.getItem(`twiggy.${key}`) ?? fallback;

export function Chat(props: {
  name: string;
  orders: Record<string, Order>;
  cart: Cart | null;
  onCart: (cart: Cart) => void;
  /** Something to say right away, for example after "Review order" in the cart. */
  ask: string | null;
  onAsked: () => void;
}) {
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [aloud, setAloud] = useState(() => remembered('talk', 'no') === 'yes');
  const [handsFree, setHandsFree] = useState(false);
  const [lang, setLang] = useState(() => remembered('lang', 'en-IN'));
  const [welcome, setWelcome] = useState<Welcome | null>(null);
  const silences = useRef(0);
  const thread = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const mic = useMicrophone(lang, {
    heard(text) {
      silences.current = 0;
      if (handsFree && /^(stop|stop listening|bas|bas karo|band karo)\W*$/i.test(text)) return setHandsFree(false);
      void send(text, true);
    },
    silence() {
      if (!handsFree || problem) return;
      if (++silences.current < 2) return mic.start();
      setHandsFree(false);
      mic.setProblem('Hands-free is off, because nobody spoke. Tap the mic to talk again.');
    },
  });

  useEffect(() => {
    api('/api/chat').then(
      (r) =>
        setMessages(
          r.messages.map((m: { id: number; role: Message['role']; content: string; parts: Part[] }) => ({
            id: String(m.id),
            role: m.role,
            text: m.content,
            parts: m.parts,
            running: null,
          })),
        ),
      (error) => {
        setMessages([]);
        setProblem(messageOf(error));
      },
    );
    api<Welcome>('/api/suggestions').then(setWelcome, () => {});
    return () => window.speechSynthesis?.cancel();
  }, []);
  // Follow the conversation, but never past the question: a long answer is read from its beginning.
  useEffect(() => {
    if (!messages?.length) return;
    const box = thread.current!;
    const question = [...box.querySelectorAll<HTMLElement>('.mine')].at(-1);
    const start = question ? question.offsetTop - 16 : 0;
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    box.scrollTo({ top: Math.min(start, box.scrollHeight - box.clientHeight), behavior: calm ? 'auto' : 'smooth' });
  }, [messages]);

  const sayAtOnce = useEffectEvent((text: string) => {
    props.onAsked();
    void send(text);
  });
  const ready = messages !== null && !busy;
  useEffect(() => {
    if (props.ask && ready) sayAtOnce(props.ask);
  }, [props.ask, ready]);

  async function send(raw: string, spoken = false) {
    const text = raw.trim();
    if (!text || busy) return;
    const id = crypto.randomUUID();
    const update = (change: (m: Message) => Partial<Message>) =>
      setMessages((all) => (all ?? []).map((m) => (m.id === id ? { ...m, ...change(m) } : m)));
    const listenAgain = () => {
      if (spoken && handsFree) mic.start();
    };
    const speaker = canSpeak && (aloud || spoken) ? new Speaker(lang, listenAgain) : null;
    setBusy(true);
    setProblem(null);
    setDraft('');
    setMessages((all) => [
      ...(all ?? []),
      { id: `${id}-u`, role: 'user', text, parts: [], running: null },
      { id, role: 'assistant', text: '', parts: [], running: '' },
    ]);
    try {
      await streamChat(text, (e) => {
        if (e.type === 'text') {
          speaker?.add(e.delta);
          update((m) => ({ text: m.text + e.delta, running: null }));
        } else if (e.type === 'tool_start') update(() => ({ running: e.name }));
        else if (e.type === 'cart') props.onCart(e.cart);
        else update((m) => ({ parts: [...m.parts, e], running: null }));
      });
      speaker?.end();
    } catch (error) {
      setProblem(messageOf(error));
      setHandsFree(false);
      setMessages((all) => (all ?? []).filter((m) => m.id !== id || m.text || m.parts.length));
    } finally {
      update(() => ({ running: null }));
      setBusy(false);
      if (!spoken) input.current?.focus({ preventScroll: true });
    }
  }

  const reset = async () => {
    await api('/api/chat/reset', { method: 'POST' });
    setMessages([]);
  };
  const toggleHandsFree = () => {
    silences.current = 0;
    setHandsFree(!handsFree);
    if (handsFree) mic.stop();
    else mic.start();
  };
  const toggleAloud = () => {
    localStorage.setItem('twiggy.talk', aloud ? 'no' : 'yes');
    if (aloud) window.speechSynthesis.cancel();
    setAloud(!aloud);
  };
  const last = messages?.at(-1);

  return (
    <main className="chat">
      {messages && messages.length > 0 && <h1 className="hidden">Chat with Genie</h1>}
      <div ref={thread} className="thread" role="log" aria-label="Conversation with Genie" aria-busy={busy}>
        {messages?.length === 0 && <Greeting name={props.name} welcome={welcome} onPick={send} />}
        {messages?.map((m) =>
          m.role === 'user' ? (
            <p key={m.id} className="mine">
              {m.text}
            </p>
          ) : (
            <Boundary key={m.id} instead={<p className="say">{m.text}</p>}>
              <Reply message={m} active={m === last && !busy} {...props} onPick={send} />
            </Boundary>
          ),
        )}
      </div>

      <div className="composer">
        {(problem ?? mic.problem) && <Notice>{problem ?? mic.problem}</Notice>}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send(draft);
          }}
        >
          <textarea
            ref={input}
            rows={1}
            value={mic.listening ? mic.draft : draft}
            maxLength={1000}
            readOnly={mic.listening}
            placeholder={mic.listening ? 'Listening…' : 'What do you feel like?'}
            aria-label="Message to Genie"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send(draft);
              }
            }}
          />
          {canListen && (
            <button
              type="button"
              className={`round ${mic.listening ? 'live' : ''}`}
              onClick={mic.listening ? mic.stop : mic.start}
              disabled={busy}
              aria-label={mic.listening ? 'Stop listening' : 'Talk to Genie'}
            >
              <Icon name="mic" />
            </button>
          )}
          <button className="round primary" disabled={busy || !draft.trim()} aria-label="Send">
            <Icon name="send" />
          </button>
        </form>
        <div className="under">
          {canListen && canSpeak && (
            <button className="link" onClick={toggleHandsFree} aria-pressed={handsFree} disabled={busy && !handsFree}>
              <Icon name="mic" />
              {handsFree ? 'Hands-free is on' : 'Go hands-free'}
            </button>
          )}
          {canSpeak && (
            <button className="link" onClick={toggleAloud} aria-pressed={aloud}>
              <Icon name={aloud ? 'sound' : 'mute'} />
              {aloud ? 'Reading replies aloud' : 'Replies are silent'}
            </button>
          )}
          {canListen && (
            <label className="link">
              Voice
              <select
                value={lang}
                onChange={(e) => {
                  localStorage.setItem('twiggy.lang', e.target.value);
                  setLang(e.target.value);
                }}
              >
                {LANGUAGES.map(([id, text]) => (
                  <option key={id} value={id}>
                    {text}
                  </option>
                ))}
              </select>
            </label>
          )}
          {messages && messages.length > 0 && (
            <button className="link" onClick={reset} disabled={busy}>
              New chat
            </button>
          )}
        </div>
      </div>
    </main>
  );
}

function Greeting(props: { name: string; welcome: Welcome | null; onPick: (text: string) => void }) {
  const { suggestion, usual } = props.welcome ?? {};
  return (
    <div className="welcome">
      <h1>What are you hungry for{props.name === 'Guest' ? '' : `, ${props.name.split(' ')[0]}`}?</h1>
      <p>
        Say it any way you like. Genie finds it, checks it against your diet and allergies, and asks before ordering.
      </p>
      {suggestion && suggestion.dishes.length > 0 && (
        <button className="idea" onClick={() => props.onPick(suggestion.ask)}>
          <span className="plates">
            {suggestion.dishes.map((d) => (
              <Food key={d.dish_id} name={d.name} size={56} />
            ))}
          </span>
          <span>
            <strong>{suggestion.reason}</strong>
            {suggestion.dishes.map((d) => d.name).join(', ')}
          </span>
        </button>
      )}
      <div className="chips">
        {usual && <button onClick={() => props.onPick('My usual')}>My usual from {usual.restaurant_name}</button>}
        {EXAMPLES.map((text) => (
          <button key={text} onClick={() => props.onPick(text)}>
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

function Reply(props: {
  message: Message;
  active: boolean;
  orders: Record<string, Order>;
  cart: Cart | null;
  onPick: (text: string) => void;
}) {
  const { message: m, active, onPick } = props;
  const isTool = (p: Part): p is ToolPart => p.type === 'tool';
  const shown = m.parts.filter((p) => !isTool(p)).sort((a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type));
  const hasBill = shown.some((p) => p.type === 'preview');
  return (
    <article className="genie">
      <Trace tools={m.parts.filter(isTool)} running={m.running} />
      {m.running === '' && (
        <p className="thinking" role="status" aria-label="Genie is thinking">
          <i />
          <i />
          <i />
        </p>
      )}
      {m.text && (
        <div className="say">
          {m.text.split(/\n{2,}/).map((paragraph, i) => (
            <p key={i}>{paragraph}</p>
          ))}
        </div>
      )}
      {shown.map((p, i) => {
        switch (p.type) {
          case 'preview':
            return (
              <Slip key={i} bill={p.preview}>
                <Cautions preview={p.preview} />
                {active && (
                  <div className="actions">
                    <button className="primary" onClick={() => onPick('Yes, place it')}>
                      Yes, place it
                    </button>
                    <button onClick={() => onPick('Not now')}>Not now</button>
                  </div>
                )}
              </Slip>
            );
          case 'plans': {
            const chosen = active ? (props.cart?.restaurant?.restaurant_id ?? null) : p.in_cart;
            return <Plans key={i} plans={p.plans} people={p.people} chosen={chosen} active={active} onPick={onPick} />;
          }
          case 'options':
            return <Options key={i} options={p.options} active={active} instead={hasBill} onPick={onPick} />;
          case 'order':
            return <Tracker key={i} order={props.orders[p.order.order_id] ?? p.order} />;
          case 'chips':
            return (
              active && (
                <div key={i} className="chips">
                  {p.chips.map((c) => (
                    <button key={c} onClick={() => onPick(c)}>
                      {c}
                    </button>
                  ))}
                </div>
              )
            );
        }
      })}
    </article>
  );
}
