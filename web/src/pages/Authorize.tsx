import { useEffect, useState, type ReactNode } from 'react';
import { api, messageOf, type Me, type Scope } from '../api.ts';
import { Brand, Icon, Notice, useAttempt } from '../parts/ui.tsx';
import { Auth } from './Auth.tsx';
import { ApprovalChoice } from './Profile.tsx';

interface Asked {
  app: string;
  verified_host: string | null;
  returns_to: string;
  returns_to_this_computer: boolean;
  scopes: Scope[];
}
const PROBLEMS: Record<string, [title: string, text: string]> = {
  unknown_app: ['This app is not known here', 'Twiggy could not find out who is asking. Start again from the app.'],
  bad_return_address: [
    'This link is not safe to use',
    'The app asked to be answered at an address it never registered, so Twiggy stopped here. Start again from the app.',
  ],
};

const Sheet = ({ children }: { children: ReactNode }) => (
  <main className="sheet">
    <p className="brand">
      <Brand />
    </p>
    {children}
  </main>
);

/** The page an app such as Claude or ChatGPT sends people to: who is asking, what it may do, and yes or no. */
export function Authorize(props: { me: Me | null; onMe: (me: Me) => void; onSignIn: () => void }) {
  const params = new URLSearchParams(location.search);
  const id = params.get('request') ?? '';
  const known = PROBLEMS[params.get('problem') ?? ''];
  const [asked, setAsked] = useState<Asked | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [mayOrder, setMayOrder] = useState(true);
  const [answered, setAnswered] = useState<'allowed' | 'declined' | null>(null);
  const { problem, busy, attempt } = useAttempt();
  const broken = known !== undefined;
  useEffect(() => {
    if (broken) return;
    api<Asked>(`/api/oauth/requests/${id}`).then(setAsked, (error) => setFailed(messageOf(error)));
  }, [id, broken]);

  if (known || failed) {
    const [title, text] = known ?? ['This request has ended', failed!];
    return (
      <Sheet>
        <h1>{title}</h1>
        <p>{text}</p>
      </Sheet>
    );
  }
  if (!asked) return null;
  if (!props.me) {
    return (
      <Auth
        onDone={props.onSignIn}
        reason={
          <>
            <h1>{asked.app} would like to order for you</h1>
            <p>Log in to Twiggy first. Then you decide what it may do. {asked.app} never sees your password.</p>
          </>
        }
      />
    );
  }
  if (answered) {
    return (
      <Sheet>
        <h1>{answered === 'allowed' ? `${asked.app} is connected` : 'Nothing was connected'}</h1>
        <p>You can close this page and go back to {asked.app}.</p>
      </Sheet>
    );
  }
  const answer = (allow: boolean) =>
    attempt(async () => {
      const scopes = mayOrder ? ['read', 'order'] : ['read'];
      const { redirect_to } = await api(`/api/oauth/requests/${id}`, { body: { allow, scopes } });
      setAnswered(allow ? 'allowed' : 'declined');
      location.assign(redirect_to);
    });
  const { user, profile } = props.me;
  return (
    <Sheet>
      <h1>Let {asked.app} use your Twiggy account?</h1>
      <p className={asked.verified_host ? 'ok' : 'warn'}>
        {asked.verified_host
          ? `Confirmed: this request comes from ${asked.verified_host}`
          : `This app chose its own name, and the answer goes to ${asked.returns_to}. Continue only if you started this yourself.`}
      </p>
      <section className="card">
        <ul className="grants">
          <li>
            <Icon name="check" />
            See menus, your food profile, cart and orders
          </li>
          {asked.scopes.includes('order') && (
            <li>
              <label className="check">
                <input type="checkbox" checked={mayOrder} onChange={(e) => setMayOrder(e.target.checked)} />
                Change your cart and place or cancel orders
              </label>
            </li>
          )}
          <li className="never">
            <Icon name="close" />
            It can never change your diet, allergies, address or password
          </li>
        </ul>
        {mayOrder && <ApprovalChoice profile={profile} onSaved={(p) => props.onMe({ user, profile: p })} />}
      </section>
      {problem && <Notice>{problem}</Notice>}
      <div className="actions">
        <button className="primary" disabled={busy} onClick={() => answer(true)}>
          Allow
        </button>
        <button disabled={busy} onClick={() => answer(false)}>
          Cancel
        </button>
      </div>
      <p className="muted">
        Signed in as {user.email ?? `${user.name}, a guest`}. You can disconnect {asked.app} at any time in your
        profile.
      </p>
    </Sheet>
  );
}
