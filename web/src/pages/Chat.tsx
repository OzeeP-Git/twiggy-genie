import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { api, messageOf, streamChat, type ApiError, type Cart, type Order, type Part, type ToolPart } from '../api.ts';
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
/** Things to say, each with a dish to look at. */
const EXAMPLES = [
  ['Something spicy under ₹300 in 30 minutes', 'Mysore Masala Dosa'],
  ['Dinner for four, one of us is Jain', 'Veg Thali'],
  ['Kuch meetha mangwa do', 'Gulab Jamun'],
  ['Which place near me is rated best?', 'Paneer Butter Masala'],
] as const;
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
  /** Id of the last message the server has saved. Anything newer is an answer we have not shown yet. */
  const newest = useRef(0);
  const thread = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const voice = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const away = (e: Event) => {
      if (voice.current && !voice.current.contains(e.target as Node)) voice.current.open = false;
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, []);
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
    loadChat().then(
      (chat) => {
        newest.current = chat.newest;
        setMessages(chat.messages);
      },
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
    // What is said before the old messages have arrived would be replaced by them.
    if (!text || busy || !messages) return;
    const id = crypto.randomUUID();
    const update = (change: (m: Message) => Partial<Message>) =>
      setMessages((all) => (all ?? []).map((m) => (m.id === id ? { ...m, ...change(m) } : m)));
    const listenAgain = () => {
      if (spoken && handsFree) mic.start();
    };
    const speaker = canSpeak && (aloud || spoken) ? new Speaker(lang, listenAgain) : null;
    let heard = '';
    setBusy(true);
    setProblem(null);
    setDraft('');
    setMessages((all) => [
      ...(all ?? []),
      { id: `${id}-u`, role: 'user', text, parts: [], running: null },
      { id, role: 'assistant', text: '', parts: [], running: '' },
    ]);
    try {
      newest.current = await streamChat(text, (e) => {
        if (e.type === 'text') {
          heard += e.delta;
          speaker?.add(e.delta);
          update((m) => ({ text: m.text + e.delta, running: null }));
        } else if (e.type === 'tool_start') update(() => ({ running: e.name }));
        else if (e.type === 'cart') props.onCart(e.cart);
        else update((m) => ({ parts: [...m.parts, e], running: null }));
      });
      speaker?.end();
    } catch (error) {
      const cutOff = (error as ApiError).code === 'CUT_OFF';
      if (cutOff) {
        update(() => ({ running: '' }));
        setProblem('The connection dropped. Getting the answer…');
      }
      const chat = cutOff ? await answerAfterAll(newest.current) : null;
      if (chat) {
        newest.current = chat.newest;
        setMessages(chat.messages);
        setProblem(null);
        api('/api/cart').then(
          (r) => props.onCart(r.cart),
          () => {},
        );
        const { text: whole } = chat.messages.at(-1)!;
        speaker?.add(whole.startsWith(heard) ? whole.slice(heard.length) : whole);
        speaker?.end();
        return;
      }
      setHandsFree(false);
      if (cutOff) {
        // It never got there. Give the words back instead of losing them.
        setProblem('The connection dropped before Genie heard you. Please send it again.');
        setDraft((typed) => [text, typed].filter(Boolean).join(' '));
        setMessages((all) => (all ?? []).filter((m) => m.id !== id && m.id !== `${id}-u`));
      } else {
        setProblem(messageOf(error));
        setMessages((all) => (all ?? []).filter((m) => m.id !== id || m.text || m.parts.length));
      }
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
      <header className="chat-head">
        <h1 className="brand">Genie</h1>
        {canListen && canSpeak && (
          <button className="quiet" onClick={toggleHandsFree} aria-pressed={handsFree} disabled={busy && !handsFree}>
            <Icon name="mic" />
            <span className="label">{handsFree ? 'Hands-free is on' : 'Go hands-free'}</span>
          </button>
        )}
        {(canSpeak || canListen) && (
          <details className="menu" ref={voice}>
            <summary>
              <Icon name={aloud ? 'sound' : 'mute'} />
              <span className="label">Voice</span>
            </summary>
            <div>
              {canSpeak && (
                <label className="check">
                  <input type="checkbox" checked={aloud} onChange={toggleAloud} />
                  Read replies aloud
                </label>
              )}
              {canListen && (
                <label className="field">
                  I speak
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
            </div>
          </details>
        )}
        {messages && messages.length > 0 && (
          <button className="quiet" onClick={reset} disabled={busy}>
            <Icon name="plus" />
            <span className="label">New chat</span>
          </button>
        )}
      </header>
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
              className={`round ${mic.listening ? 'live' : 'quiet'}`}
              onClick={mic.listening ? mic.stop : mic.start}
              disabled={busy}
              aria-label={mic.listening ? 'Stop listening' : 'Talk to Genie'}
            >
              <Icon name="mic" />
            </button>
          )}
          <button className="round primary" disabled={!ready || !draft.trim()} aria-label="Send">
            <Icon name="send" />
          </button>
        </form>
        <p className={messages?.length ? 'promise said' : 'promise'}>Nothing is ordered until you say yes.</p>
      </div>
    </main>
  );
}

interface Saved {
  messages: Message[];
  /** Id of the last message the server has saved. */
  newest: number;
  busy: boolean;
}
async function loadChat(): Promise<Saved> {
  const { messages, busy } = await api<{
    messages: { id: number; role: Message['role']; content: string; parts: Part[] }[];
    busy: boolean;
  }>('/api/chat');
  return {
    busy,
    newest: Number(messages.at(-1)?.id ?? 0),
    messages: messages.map((m) => ({ id: String(m.id), role: m.role, text: m.content, parts: m.parts, running: null })),
  };
}
/** The connection broke, but the server finishes and saves the turn. Waits for that, or returns null if it never got there. */
async function answerAfterAll(newest: number): Promise<Saved | null> {
  let idle = 0;
  for (const end = Date.now() + 60_000; Date.now() < end; await new Promise((done) => setTimeout(done, 1200))) {
    const chat = await loadChat().catch(() => null);
    if (!chat) continue; // still offline
    if (chat.newest > newest) return chat;
    // A message may be on its way in. Idle twice in a row means it is not.
    idle = chat.busy ? 0 : idle + 1;
    if (idle > 1) return null;
  }
  return null;
}

function Greeting(props: { name: string; welcome: Welcome | null; onPick: (text: string) => void }) {
  const { suggestion, usual } = props.welcome ?? {};
  return (
    <div className="welcome">
      <div>
        <h2>What are you hungry for{props.name === 'Guest' ? '' : `, ${props.name.split(' ')[0]}`}?</h2>
        <p>
          Say it in your own words. Genie finds it, checks it against your diet and allergies, and shows you the bill
          first.
        </p>
      </div>
      {suggestion && suggestion.dishes.length > 0 && (
        <button className="idea" onClick={() => props.onPick(suggestion.ask)}>
          <span>
            <strong>{suggestion.reason}</strong>
            {suggestion.dishes.map((d) => d.name).join(', ')}
            <span className="link">Show me</span>
          </span>
          <span className="plates">
            {suggestion.dishes.slice(0, 3).map((d) => (
              <Food key={d.dish_id} name={d.name} size={68} />
            ))}
          </span>
        </button>
      )}
      <div className="examples">
        {usual && (
          <button onClick={() => props.onPick('My usual')}>
            <Food name="Masala Dosa" size={42} />
            My usual from {usual.restaurant_name}
          </button>
        )}
        {EXAMPLES.slice(0, usual ? 3 : 4).map(([text, dish]) => (
          <button key={text} onClick={() => props.onPick(text)}>
            <Food name={dish} size={42} />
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
      <img className="face" src="/icon.svg" alt="" />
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
