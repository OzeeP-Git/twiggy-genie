import type { AuthService, ProfileInput } from '../src/services/auth.ts';

let local: AuthService | null = null;
/** Called by a server that runs in this process. It can sign people in directly. */
export const useLocalSessions = (auth: AuthService) => void (local = auth);

/**
 * A new person signed in to Twiggy, as the web app would do it. Genie uses the paid model only for them, not for tokens.
 * On a deployment this goes through the guest button, which is limited to 20 a minute, so it may have to wait.
 */
export async function getSession(profile: ProfileInput): Promise<string> {
  if (local) return (await local.createGuest(profile, 'session')).token;
  const { api, baseUrl } = await import('./client.ts');
  for (;;) {
    const res = await fetch(`${baseUrl}/api/auth/demo`, { method: 'POST' });
    if (res.status === 429) {
      await new Promise((done) => setTimeout(done, 1000 * Number(res.headers.get('retry-after') ?? 10)));
      continue;
    }
    const token = /twiggy_session=([^;]+)/.exec(res.headers.get('set-cookie') ?? '')?.[1];
    if (!token) throw new Error(`guest session: ${res.status}`);
    // The guest button gives everyone the same profile. This one replaces all of it.
    const whole = { diet: 'nonveg', allergens: [], budget: null, city: 'Bengaluru', ...profile };
    const { status, body } = await api(token, 'PUT', '/api/profile', whole);
    if (status !== 200) throw new Error(`guest profile: ${status} ${JSON.stringify(body)}`);
    return token;
  }
}
