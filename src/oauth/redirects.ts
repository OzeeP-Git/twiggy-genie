/** Desktop editors that take the answer through their own link type instead of a web address. */
const APP_SCHEMES = new Set([
  'cursor',
  'vscode',
  'vscode-insiders',
  'windsurf',
  'zed',
  'goose',
  'raycast',
  'warp',
  'trae',
  'kiro',
]);
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

function parse(uri: string): URL | null {
  try {
    return new URL(uri);
  } catch {
    return null;
  }
}
const isLoopback = (url: URL) => url.protocol === 'http:' && LOOPBACK.has(url.hostname);

/**
 * Where an authorization code may be sent: an https address, this computer, or a known desktop app.
 * Everything else is refused, above all script links such as javascript: and data:.
 */
export function isAllowedRedirect(uri: string): boolean {
  const url = parse(uri);
  if (!url || uri.length > 500 || uri.includes('#') || url.username || url.password) return false;
  if (url.protocol === 'https:') return url.hostname.includes('.');
  if (url.protocol === 'http:') return isLoopback(url);
  const scheme = url.protocol.slice(0, -1);
  return APP_SCHEMES.has(scheme) || /^[a-z][a-z0-9+-]*(\.[a-z0-9+-]+)+$/.test(scheme);
}

/** Exact match, except that an app on this computer may listen on any port (RFC 8252, section 7.3). */
export function matchesRedirect(registered: readonly string[], given: string): boolean {
  if (registered.includes(given)) return true;
  const url = parse(given);
  if (!url || !isLoopback(url)) return false;
  return registered.some((uri) => {
    const known = parse(uri);
    return (
      known !== null &&
      isLoopback(known) &&
      known.hostname === url.hostname &&
      known.pathname === url.pathname &&
      known.search === url.search
    );
  });
}

/** What the person is told about where the answer goes. */
export function describeRedirect(uri: string): { host: string; local: boolean } {
  const url = parse(uri)!;
  if (isLoopback(url)) return { host: 'an app on this computer', local: true };
  return url.protocol === 'https:'
    ? { host: url.hostname, local: false }
    : { host: `the ${url.protocol.slice(0, -1)} app`, local: true };
}

/** Adds the answer to the address the client asked for, keeping what is already there. */
export function withParams(uri: string, params: Record<string, string | null | undefined>): string {
  const url = new URL(uri);
  for (const [name, value] of Object.entries(params)) if (value != null) url.searchParams.set(name, value);
  return url.toString();
}
