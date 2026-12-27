import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, clock, day, type ApprovalMode, type Assistants, type Me, type Profile, type User } from '../api.ts';
import { ProfileFields, toBody } from '../parts/ProfileFields.tsx';
import { toolDone } from '../parts/Trace.tsx';
import { Choice, Copyable, Notice, useAttempt } from '../parts/ui.tsx';
import { Link } from '../router.tsx';
import { savedTheme, setTheme, type Theme } from '../theme.ts';

export function ProfilePage({ me, onMe, onLeave }: { me: Me; onMe: (me: Me) => void; onLeave: () => void }) {
  const saved = (profile: Profile) => onMe({ ...me, profile });
  return (
    <main className="page">
      <header className="person">
        <span className="initial" aria-hidden="true">
          {me.user.name.charAt(0).toUpperCase()}
        </span>
        <div>
          <h1>{me.user.name}</h1>
          <p className="muted">{me.user.email ?? 'Your cart and orders are kept for two weeks'}</p>
        </div>
      </header>
      <div className="settings">
        <div>
          <FoodForm profile={me.profile} onSaved={saved} />
          <AppearanceCard />
        </div>
        <div>
          <AssistantsCard profile={me.profile} onSaved={saved} />
          <AccountCard user={me.user} onKept={(user) => onMe({ ...me, user })} onLeave={onLeave} />
        </div>
      </div>
      {/* On a wide screen these are in the sidebar. */}
      <p className="about-links">
        <Link to="/developers">Use it in Claude or ChatGPT</Link>
        <Link to="/results">How well it works</Link>
      </p>
    </main>
  );
}

function FoodForm({ profile, onSaved }: { profile: Profile; onSaved: (p: Profile) => void }) {
  const [form, setForm] = useState({ ...profile, budget: profile.budget ? String(profile.budget) : '' });
  const [done, setDone] = useState(false);
  const { problem, busy, attempt } = useAttempt();
  const save = (e: FormEvent) => {
    e.preventDefault();
    void attempt(async () => {
      onSaved((await api('/api/profile', { method: 'PUT', body: toBody(form) })).profile);
      setDone(true);
    });
  };
  return (
    <form onSubmit={save} className="card">
      <h2>What Genie must respect</h2>
      <ProfileFields
        value={form}
        onChange={(value) => {
          setForm({ ...form, ...value });
          setDone(false);
        }}
      />
      {problem && <Notice>{problem}</Notice>}
      {done && (
        <p className="ok" role="status">
          Saved. It applies from your next message, in every assistant.
        </p>
      )}
      <button className="primary" disabled={busy}>
        Save
      </button>
    </form>
  );
}

const MODES: readonly (readonly [ApprovalMode, string])[] = [
  ['chat', 'My yes in the chat'],
  ['big', 'Above ₹2,000, my tap here'],
  ['always', 'Always my tap here'],
];
/** How other assistants may order. Shown here and when an app connects. */
export function ApprovalChoice({ profile, onSaved }: { profile: Profile; onSaved: (p: Profile) => void }) {
  const { problem, attempt } = useAttempt();
  return (
    <>
      <Choice
        name="approval"
        legend="Before another assistant orders, it needs"
        options={MODES}
        value={profile.approval}
        onChange={(approval) =>
          attempt(async () => onSaved((await api('/api/profile', { method: 'PUT', body: { approval } })).profile))
        }
      />
      {problem && <Notice>{problem}</Notice>}
    </>
  );
}

const ago = (iso: string | null) => (iso ? `last used ${day(iso)}, ${clock(iso)}` : 'not used yet');

const described = ({ tool, ok, detail }: Assistants['activity'][number]) => {
  if (!ok) return `Twiggy refused ${tool}: ${detail}`;
  // Not placed yet, so "Placed the order" would be wrong.
  return tool === 'place_order' && !detail.startsWith('TWG-')
    ? `Wanted to order: ${detail}`
    : `${toolDone(tool)}: ${detail}`;
};

function AssistantsCard({ profile, onSaved }: { profile: Profile; onSaved: (p: Profile) => void }) {
  const [all, setAll] = useState<Assistants | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const { problem, attempt } = useAttempt();
  const load = useCallback(() => api<Assistants>('/api/assistants').then(setAll), []);
  useEffect(() => {
    load().catch(() => {});
  }, [load]);
  const remove = (path: string) =>
    attempt(async () => {
      await api(path, { method: 'DELETE' });
      await load();
    });
  return (
    <section className="card">
      <h2>Other assistants</h2>
      <p>
        Twiggy also works in Claude, ChatGPT, Cursor and other apps. Your diet, allergies and confirmations apply there
        too, and an assistant can never change them. <Link to="/developers">See how to connect</Link>
      </p>
      <ApprovalChoice profile={profile} onSaved={onSaved} />
      {all && all.connections.length + all.tokens.length > 0 && (
        <ul className="rows">
          {all.connections.map((c) => (
            <li key={c.id}>
              <div className="grow">
                <strong>{c.app}</strong>
                <span className="muted">
                  {c.scopes.includes('order') ? 'Can order' : 'Can only look'}, {ago(c.last_used_at)}
                </span>
              </div>
              <button onClick={() => remove(`/api/assistants/${c.id}`)}>Disconnect</button>
            </li>
          ))}
          {all.tokens.map((t) => (
            <li key={t.id}>
              <div className="grow">
                <strong>{t.label}</strong>
                <span className="muted">
                  Token until {day(t.expires_at)}, {ago(t.last_used_at)}
                </span>
              </div>
              <button onClick={() => remove(`/api/tokens/${t.id}`)}>Revoke</button>
            </li>
          ))}
        </ul>
      )}
      {fresh && (
        <>
          <p className="ok" role="status">
            Copy it now. It will not be shown again.
          </p>
          <Copyable text={fresh} label="new token" />
        </>
      )}
      {problem && <Notice>{problem}</Notice>}
      <button
        onClick={() =>
          attempt(async () => {
            setFresh((await api('/api/tokens', { body: { label: 'My assistant' } })).token);
            await load();
          })
        }
      >
        Create a token
      </button>
      {all && all.activity.length > 0 && (
        <details>
          <summary>What they did</summary>
          <ul className="rows">
            {all.activity.map((a, i) => (
              <li key={i} className={a.ok ? '' : 'refused'}>
                <div className="grow">
                  <span>{described(a)}</span>
                  <span className="muted">
                    {a.assistant}, {day(a.at)}, {clock(a.at)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function AppearanceCard() {
  const [theme, choose] = useState(savedTheme);
  return (
    <section className="card">
      <h2>Appearance</h2>
      <Choice<Theme>
        name="theme"
        legend="Colours"
        quiet
        options={[
          ['system', 'Like my device'],
          ['light', 'Light'],
          ['dark', 'Dark'],
        ]}
        value={theme}
        onChange={(value) => {
          setTheme(value);
          choose(value);
        }}
      />
    </section>
  );
}

function AccountCard(props: { user: User; onKept: (user: User) => void; onLeave: () => void }) {
  const guest = props.user.kind === 'eval';
  const [done, setDone] = useState<string | null>(null);
  const [sure, setSure] = useState(false);
  const { problem, busy, attempt } = useAttempt();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const body = Object.fromEntries(new FormData(form));
    void attempt(async () => {
      if (guest) props.onKept((await api('/api/auth/keep', { body })).user);
      else await api('/api/account/password', { method: 'PUT', body });
      setDone(guest ? 'This account is yours now.' : 'Password changed. Other devices were signed out.');
      form.reset();
    });
  };
  const leave = (path: string, method: string) =>
    attempt(async () => {
      await api(path, { method });
      props.onLeave();
    });
  return (
    <section className="card">
      <h2>{guest ? 'Keep this account' : 'Your account'}</h2>
      {guest && <p>You are here as a guest. Add an email and a password to keep your cart, orders and profile.</p>}
      <form onSubmit={submit}>
        {guest ? (
          <>
            <label className="field">
              Name
              <input name="name" required maxLength={80} autoComplete="name" />
            </label>
            <label className="field">
              Email
              <input name="email" type="email" required autoComplete="email" />
            </label>
            <label className="field">
              Password
              <input name="password" type="password" required minLength={8} autoComplete="new-password" />
            </label>
          </>
        ) : (
          <div className="row">
            <label className="field">
              Current password
              <input name="current" type="password" required autoComplete="current-password" />
            </label>
            <label className="field">
              New password
              <input name="next" type="password" required minLength={8} autoComplete="new-password" />
            </label>
          </div>
        )}
        <button className={guest ? 'primary' : ''} disabled={busy}>
          {guest ? 'Keep my account' : 'Change password'}
        </button>
      </form>
      {done && (
        <p className="ok" role="status">
          {done}
        </p>
      )}
      {problem && <Notice>{problem}</Notice>}
      <div className="actions">
        <button onClick={() => leave('/api/auth/logout', 'POST')}>Log out</button>
        {sure ? (
          <button className="danger" onClick={() => leave('/api/account', 'DELETE')}>
            Yes, delete everything
          </button>
        ) : (
          <button onClick={() => setSure(true)}>Delete account</button>
        )}
      </div>
    </section>
  );
}
