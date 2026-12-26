/**
 * A stand-in for Claude or ChatGPT: connects to /mcp from a browser on another origin, previews an order and shows the
 * card in a sandboxed frame, using the official host library. What the card tells the host is kept in window.told.
 */
import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const ask = new URLSearchParams(location.search);
const twiggy = ask.get('twiggy')!;
const told: string[] = [];
const opened: string[] = [];
Object.assign(window, { told, opened });

const profile = ask.get('profile') ?? '{"diet":"nonveg","city":"Bengaluru"}';
const token: string =
  ask.get('token') ??
  (
    await (
      await fetch(`${twiggy}/api/eval/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: profile,
      })
    ).json()
  ).token;
Object.assign(window, { token });

const client = new Client({ name: 'host', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
await client.connect(
  new StreamableHTTPClientTransport(new URL(`${twiggy}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }),
);
const { tools } = await client.listTools();
const tool = tools.find((t) => t.name === 'preview_order')!;
const uri = (tool._meta as { ui: { resourceUri: string } }).ui.resourceUri;
const { contents } = await client.readResource({ uri });
const html = (contents[0] as { text: string }).text;

for (const [dish_id, quantity] of JSON.parse(ask.get('dishes') ?? '[["D0001",1]]')) {
  await client.callTool({ name: 'add_to_cart', arguments: { dish_id, quantity } });
}
const result = await client.callTool({ name: 'preview_order', arguments: {} });

const theme = ask.get('theme') === 'dark' ? 'dark' : 'light';
document.documentElement.dataset.theme = theme;
const frame = document.querySelector('iframe')!;
const bridge = new AppBridge(
  client,
  { name: 'Test host', version: '1.0.0' },
  { openLinks: {}, serverTools: {}, updateModelContext: { text: {} } },
  { hostContext: { theme } },
);
bridge.onsizechange = ({ height }) => {
  if (height) frame.style.height = `${height}px`;
};
bridge.onupdatemodelcontext = async ({ content }) => {
  told.push(...(content ?? []).map((c) => (c as { text: string }).text));
  return {};
};
bridge.onopenlink = async ({ url }) => {
  opened.push(url);
  return {};
};
bridge.oninitialized = async () => {
  await bridge.sendToolInput({ arguments: {} });
  await bridge.sendToolResult(result as Parameters<typeof bridge.sendToolResult>[0]);
  document.body.dataset.ready = 'yes';
};
await bridge.connect(new PostMessageTransport(frame.contentWindow!, frame.contentWindow!));
// Hosts run cards under a policy like this one: no network, no outside files.
const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:">`;
frame.srcdoc = html.replace('<head>', `<head>${policy}`);
