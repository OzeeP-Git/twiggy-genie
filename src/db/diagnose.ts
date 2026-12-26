import { lookup } from 'node:dns/promises';
import { connect } from 'node:net';

/** Says which step of reaching the database stalls: name lookup, TCP, or the server's own answer. Logs host and timings, never credentials. */
export async function diagnose(url: string): Promise<string> {
  const { hostname, port: rawPort } = new URL(url),
    port = Number(rawPort || 5432);
  const started = performance.now(),
    ms = () => `${Math.round(performance.now() - started)}ms`;
  let addresses: string[];
  try {
    addresses = (await lookup(hostname, { all: true })).map((a) => a.address);
  } catch (error) {
    return `${hostname}: name lookup failed (${(error as Error).message})`;
  }
  const tries = await Promise.all(
    addresses.map(
      (host) =>
        new Promise<string>((resolve) => {
          let step = 'no TCP answer';
          const socket = connect({ host, port });
          const finish = (text: string) => {
            socket.destroy();
            resolve(`${host} ${text} at ${ms()}`);
          };
          socket.setTimeout(4_000, () => finish(step));
          socket.on('error', (error) => finish(`${(error as NodeJS.ErrnoException).code ?? error.message}`));
          // Postgres SSLRequest: a healthy server answers with one byte before any login happens.
          socket.on('connect', () => {
            step = `TCP open, then silence`;
            socket.write(Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]));
          });
          socket.on('data', (data) => finish(`answered "${data.toString('latin1').slice(0, 1)}"`));
        }),
    ),
  );
  return `${hostname}:${port} ${tries.join('; ')}`;
}
