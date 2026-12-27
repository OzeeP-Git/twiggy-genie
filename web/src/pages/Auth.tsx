import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api, type Bill } from '../api.ts';
import { Slip } from '../parts/Slip.tsx';
import { blankProfile, ProfileFields, toBody } from '../parts/ProfileFields.tsx';
import { Brand, Choice, Notice, useAttempt } from '../parts/ui.tsx';
import { Link } from '../router.tsx';

/** What Genie answers to the sentence above it, with dishes and prices from the menus. */
const line = (dish_id: string, name: string, price: number, quantity = 1) => ({
  dish_id,
  name,
  quantity,
  price,
  line_total: price * quantity,
  veg_type: 'veg' as const,
  spice_level: 1,
  allergens: [],
  added_by: null,
  guest_id: null,
});
const SAMPLE: Bill = {
  confirmation_id: '',
  restaurant: { restaurant_id: 'R085', name: 'Sweet Corner 85' },
  items: [line('1', 'Mysore Masala Dosa', 272), line('2', 'Masala Dosa', 272, 2), line('3', 'Medu Vada', 341)],
  total: 1157,
  eta_minutes: 23,
  deliver_to: 'Indiranagar, Bengaluru',
  requires_second_confirmation: false,
  checks: ['No peanuts', 'Something for all 4, including Jain', 'Within your ₹1,200 limit'],
};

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
  const form = useRef<HTMLFormElement>(null);
  const goTo = (chosen: 'signup' | 'login') => {
    setMode(chosen);
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    form.current!.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'center' });
    const first = (chosen === 'signup' && form.current!.querySelector<HTMLInputElement>('[name=name]')) || null;
    (first ?? form.current!.querySelector<HTMLInputElement>('[name=email]')!).focus({ preventScroll: true });
  };
  return (
    <main className={reason ? 'auth asked' : 'auth'}>
      <section className="pitch">
        <div className="top">
          <p className="brand">
            <Brand />
          </p>
          {!reason && (
            <div className="enter">
              <button className="quiet" onClick={() => goTo('login')}>
                Log in
              </button>
              <button onClick={() => goTo('signup')}>Sign up</button>
            </div>
          )}
        </div>
        <div className="words">
          {reason ?? (
            <>
              <h1>Ask for dinner. Get exactly that.</h1>
              <p>
                Tell Genie what you feel like. It searches 120 kitchens in six Indian cities, keeps to your diet,
                allergies and budget, and never orders before you say yes.
              </p>
            </>
          )}
          <div className="actions">
            <button className="primary" onClick={() => enter('demo')} disabled={busy}>
              {reason ? 'Continue as a guest' : 'Try it without an account'}
            </button>
          </div>
          <p className="links">
            <Link to="/developers">Use Twiggy in Claude or ChatGPT</Link>
            <Link to="/results">How well it works</Link>
          </p>
        </div>
        {!reason && (
          <div className="sample" aria-hidden="true">
            <p className="mine">Dinner for four under ₹1,200, one of us is Jain</p>
            <Slip bill={SAMPLE} />
          </div>
        )}
      </section>
      <div className="join">
        <form ref={form} onSubmit={submit} className={signup ? 'both' : ''}>
          <div className="who">
            <h2>{signup ? 'Create your account' : 'Welcome back'}</h2>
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
          </div>
          {signup && (
            <div className="part">
              <p className="muted">What Genie must respect. You can change it any time.</p>
              <ProfileFields value={profile} onChange={setProfile} />
            </div>
          )}
          <div className="last">
            {problem && <Notice>{problem}</Notice>}
            <button className="primary wide" disabled={busy}>
              {signup ? 'Create account' : 'Log in'}
            </button>
          </div>
        </form>
      </div>
    </main>
  );
}
