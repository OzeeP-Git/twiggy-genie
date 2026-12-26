import { useState, type FormEvent, type ReactNode } from 'react';
import { api } from '../api.ts';
import { Food } from '../parts/food.tsx';
import { blankProfile, ProfileFields, toBody } from '../parts/ProfileFields.tsx';
import { Brand, Choice, Notice, useAttempt } from '../parts/ui.tsx';
import { Link } from '../router.tsx';

const TABLE = [
  'Masala Dosa',
  'Hyderabadi Chicken Biryani',
  'Pani Puri',
  'Paneer Butter Masala',
  'Veg Thali',
  'Gulab Jamun',
  'Veg Hakka Noodles',
  'Fish Fry',
];

/** Sign up, log in, or look around as a guest. reason says why, when someone was sent here on the way to something else. */
export function Auth({ onDone, reason }: { onDone: () => void; reason?: ReactNode }) {
  const [mode, setMode] = useState<'signup' | 'login'>(reason ? 'login' : 'signup');
  const [profile, setProfile] = useState(blankProfile);
  const { problem, busy, attempt } = useAttempt();
  const enter = (path: string, body?: object) =>
    attempt(async () => {
      await api(`/api/auth/${path}`, { method: 'POST', body });
      onDone();
    });
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const { email, password, name } = Object.fromEntries(new FormData(e.currentTarget));
    void enter(mode, mode === 'signup' ? { email, password, name, ...toBody(profile) } : { email, password });
  };
  const signup = mode === 'signup';
  return (
    <main className="auth">
      <section className="pitch">
        <p className="brand">
          <Brand />
        </p>
        {reason ?? (
          <>
            <h1>Ask for dinner. Get exactly that.</h1>
            <p>
              Genie orders from 120 kitchens in six cities. It knows what you eat, what you must avoid and what you want
              to spend, and it never orders before you say yes.
            </p>
          </>
        )}
        <button onClick={() => enter('demo')} disabled={busy}>
          {reason ? 'Continue as a guest' : 'Try it without an account'}
        </button>
        <p className="links">
          <Link to="/developers">Use Twiggy in Claude or ChatGPT</Link>
          <Link to="/results">How well it works</Link>
        </p>
        <div className="table">
          {TABLE.map((dish) => (
            <Food key={dish} name={dish} size={132} />
          ))}
        </div>
      </section>
      <form onSubmit={submit}>
        <Choice
          name="mode"
          legend="Account"
          quiet
          options={[
            ['signup', 'Sign up'],
            ['login', 'Log in'],
          ]}
          value={mode}
          onChange={setMode}
        />
        {signup && (
          <label className="field">
            Name
            <input name="name" required maxLength={80} autoComplete="name" />
          </label>
        )}
        <label className="field">
          Email
          <input name="email" type="email" required autoComplete="email" />
        </label>
        <label className="field">
          Password
          <input
            name="password"
            type="password"
            required
            minLength={signup ? 8 : 1}
            autoComplete={signup ? 'new-password' : 'current-password'}
          />
          {signup && <small>At least 8 characters</small>}
        </label>
        {signup && <ProfileFields value={profile} onChange={setProfile} />}
        {problem && <Notice>{problem}</Notice>}
        <button className="primary wide" disabled={busy}>
          {signup ? 'Create account' : 'Log in'}
        </button>
      </form>
    </main>
  );
}
