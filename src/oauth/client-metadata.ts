import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { AppError } from '../domain/errors.ts';
import { isAllowedRedirect } from './redirects.ts';

export interface OAuthClient {
  id: string;
  name: string;
  redirect_uris: string[];
  /** The web address the client's identity was read from. Null when the name is only its own claim. */
  verified_host: string | null;
}

const MAX_BYTES = 20_000;
const TIMEOUT_MS = 4_000;
const CACHE_MS = 10 * 60_000;

/** Addresses that belong to private networks. Our server must never be talked into fetching from them. */
const internal = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  internal.addSubnet(net, bits, 'ipv4');
}
for (const [net, bits] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  internal.addSubnet(net, bits, 'ipv6');
}

export function isPublicAddress(address: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  const ip = mapped ?? address;
  const family = isIP(ip);
  if (!family || /^::ffff:/i.test(ip)) return false;
  return !internal.check(ip, family === 4 ? 'ipv4' : 'ipv6');
}

/** A client id that is a web address names a document describing the client (Client ID Metadata Documents). */
export function isMetadataUrl(clientId: string): boolean {
  if (!clientId.startsWith('https://') || clientId.length > 300) return false;
  try {
    const url = new URL(clientId);
    const plain = !url.username && !url.password && !url.hash && !url.port;
    return plain && url.pathname.length > 1 && url.hostname.includes('.') && !isIP(url.hostname.replace(/[[\]]/g, ''));
  } catch {
    return false;
  }
}

const cache = new Map<string, { at: number; client: OAuthClient }>();

/** Reads and checks the document behind a client id. The result is kept for ten minutes. */
export async function fetchClient(clientId: string, read = readDocument): Promise<OAuthClient> {
  const cached = cache.get(clientId);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.client;
  const refuse = (why: string) => new AppError('INVALID_INPUT', `This app's description could not be used: ${why}.`);
  let doc: Record<string, unknown>;
  try {
    doc = JSON.parse(await read(new URL(clientId)));
  } catch (error) {
    throw error instanceof AppError ? error : refuse('it did not answer with a valid document');
  }
  const redirects = Array.isArray(doc.redirect_uris) ? doc.redirect_uris.filter((u) => typeof u === 'string') : [];
  if (doc.client_id !== clientId) throw refuse('it belongs to a different address');
  if (!redirects.length || !redirects.every(isAllowedRedirect)) throw refuse('it lists no usable return address');
  // We only support public clients with PKCE, so the client has to be able to work without a secret.
  const methods = doc.token_endpoint_auth_methods_supported ?? doc.token_endpoint_auth_method ?? 'none';
  if (![methods].flat().includes('none')) throw refuse('it cannot sign in without a client secret');
  const host = new URL(clientId).hostname;
  const client = {
    id: clientId,
    name: cleanName(doc.client_name, host),
    redirect_uris: redirects,
    verified_host: host,
  };
  if (cache.size > 200) cache.clear();
  cache.set(clientId, { at: Date.now(), client });
  return client;
}

/** A name the person will read on the consent page: short, one line, no control characters. */
export function cleanName(name: unknown, fallback: string): string {
  const text =
    typeof name === 'string'
      ? name
          .normalize('NFKC')
          .replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
          .trim()
      : '';
  return text.slice(0, 60) || fallback;
}

/** Fetches one small JSON document. The address is checked and then used for the connection, so it cannot change in between. */
async function readDocument(url: URL): Promise<string> {
  const [address] = await lookup(url.hostname, { all: true });
  if (!address || !isPublicAddress(address.address))
    throw new AppError('INVALID_INPUT', 'That address is not allowed.');
  return new Promise((resolve, reject) => {
    const request = get(
      url,
      {
        headers: { Accept: 'application/json' },
        timeout: TIMEOUT_MS,
        lookup: (_host, options, done) =>
          options.all ? done(null, [address]) : done(null, address.address, address.family),
      },
      (response) => {
        let body = '';
        if (response.statusCode !== 200) return void request.destroy(new Error(`status ${response.statusCode}`));
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          body += chunk;
          if (body.length > MAX_BYTES) request.destroy(new Error('too large'));
        });
        response.on('end', () => resolve(body));
      },
    );
    request.on('timeout', () => request.destroy(new Error('timeout')));
    request.on('error', reject);
    setTimeout(() => request.destroy(new Error('timeout')), TIMEOUT_MS + 1000).unref();
  });
}
