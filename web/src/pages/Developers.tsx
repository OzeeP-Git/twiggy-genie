import { useEffect, useState } from 'react';
import { messageOf } from '../api.ts';
import { Playground } from '../parts/Playground.tsx';
import { Choice, Copyable } from '../parts/ui.tsx';

interface Client {
  id: string;
  name: string;
  steps: string[];
  link?: { href: string; text: string };
  snippet?: string;
}
/** How to add the server in each app, for signing in with a Twiggy account. */
const clientsFor = (url: string): Client[] => [
  {
    id: 'claude',
    name: 'Claude',
    steps: [
      'Open Settings, then Connectors, and choose "Add custom connector".',
      'Name it Twiggy and paste the address above.',
      'Press Connect, log in to Twiggy and allow it. Works on the web, desktop and phone.',
    ],
    link: { href: 'https://claude.ai/settings/connectors', text: 'Open connector settings' },
  },
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    steps: [
      'Open Settings, then Apps, and turn on Developer mode under Advanced settings.',
      'Create an app: name it Twiggy, paste the address above and choose OAuth.',
      'Log in to Twiggy, allow it, and pick Twiggy from the tools menu in a chat.',
    ],
  },
  {
    id: 'claude-code',
    name: 'Claude Code',
    steps: ['Run this, then type /mcp and choose Authenticate.'],
    snippet: `claude mcp add --transport http twiggy ${url}`,
  },
  {
    id: 'cursor',
    name: 'Cursor',
    steps: ['Install it with one click, or add this to .cursor/mcp.json. Cursor then opens the Twiggy login.'],
    link: {
      href: `cursor://anysphere.cursor-deeplink/mcp/install?name=twiggy&config=${btoa(JSON.stringify({ url }))}`,
      text: 'Add to Cursor',
    },
    snippet: JSON.stringify({ mcpServers: { twiggy: { url } } }, null, 2),
  },
  {
    id: 'vscode',
    name: 'VS Code',
    steps: ['Install it with one click, or add this to .vscode/mcp.json.'],
    link: {
      href: `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: 'twiggy', type: 'http', url }))}`,
      text: 'Add to VS Code',
    },
    snippet: JSON.stringify({ servers: { twiggy: { type: 'http', url } } }, null, 2),
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    steps: ['Run this, then type /mcp auth twiggy.'],
    snippet: `gemini mcp add --transport http twiggy ${url}`,
  },
];
/** For scripts and apps without a login: a bearer token. */
const scriptsFor = (url: string, origin: string): Client[] => [
  {
    id: 'curl',
    name: 'curl',
    steps: ['A new test person with this profile, and their token:'],
    snippet: `TOKEN=$(curl -s ${origin}/api/eval/token -H 'Content-Type: application/json' \\
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}' | sed 's/.*"token":"\\([^"]*\\)".*/\\1/')

curl -s ${url} -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"search_restaurants","arguments":{"query":"masala dosa"}}}'`,
  },
  {
    id: 'python',
    name: 'Python',
    steps: ['With the official SDK: pip install mcp'],
    snippet: `import asyncio, httpx2
from mcp import Client
from mcp.client.streamable_http import streamable_http_client

async def main():
    profile = {"diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500}
    async with httpx2.AsyncClient() as http:
        token = (await http.post("${origin}/api/eval/token", json=profile)).json()["token"]
        http.headers["Authorization"] = f"Bearer {token}"
        async with Client(streamable_http_client("${url}", http_client=http)) as twiggy:
            print(await twiggy.call_tool("search_restaurants", {"query": "masala dosa"}))

asyncio.run(main())`,
  },
  {
    id: 'inspector',
    name: 'MCP Inspector',
    steps: ['The official test client, in a terminal. Use a token from your profile or from the curl example.'],
    snippet: `npx @modelcontextprotocol/inspector --cli ${url} --transport http \\
  --header "Authorization: Bearer $TOKEN" --method tools/list`,
  },
];

function Tabs({ clients, name, legend }: { clients: Client[]; name: string; legend: string }) {
  const [id, setId] = useState(clients[0]!.id);
  const { steps, link, snippet } = clients.find((c) => c.id === id)!;
  return (
    <div className="card">
      <Choice
        name={name}
        legend={legend}
        quiet
        options={clients.map((c) => [c.id, c.name])}
        value={id}
        onChange={setId}
      />
      {steps.length > 1 ? (
        <ol className="steps">
          {steps.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
      ) : (
        <p>{steps[0]}</p>
      )}
      {link && (
        <a className="button" href={link.href}>
          {link.text}
        </a>
      )}
      {snippet && <Copyable block text={snippet} label="the code" />}
    </div>
  );
}

interface Operation {
  method: string;
  path: string;
  tag: string;
  summary: string;
  security: Record<string, unknown>[];
}
/** The REST API behind the web app, read from the description the server generates from its own code. */
function RestApi() {
  const [operations, setOperations] = useState<Operation[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    const load = async () => {
      const { paths } = await (await fetch('/api/openapi.json')).json();
      const list = Object.entries(paths as Record<string, Record<string, { tags: string[] } & Operation>>);
      setOperations(
        list.flatMap(([path, methods]) =>
          Object.entries(methods).map(([method, o]) => ({ ...o, method, path, tag: o.tags[0]! })),
        ),
      );
    };
    load().catch((error) => setProblem(messageOf(error)));
  }, []);
  const tags = [...new Set(operations.map((o) => o.tag))];
  return (
    <>
      {problem && <p className="muted">{problem}</p>}
      {tags.map((tag) => (
        <details key={tag} className="card">
          <summary>{tag}</summary>
          <ul className="rows">
            {operations
              .filter((o) => o.tag === tag)
              .map((o) => (
                <li key={o.method + o.path}>
                  <code className="grow">
                    <b>{o.method.toUpperCase()}</b> {o.path}
                  </code>
                  <span className="muted">{o.summary}</span>
                </li>
              ))}
          </ul>
        </details>
      ))}
    </>
  );
}

export function Developers() {
  const { origin } = location;
  const url = `${origin}/mcp`;
  return (
    <main className="page developers">
      <h1>Order from Twiggy in your own assistant</h1>
      <p className="lead">
        Twiggy is an MCP server. Add one address, log in, and any assistant can search, plan, order and track for you,
        within your diet, allergies and limits. Your yes is needed before every order.
      </p>
      <Copyable text={url} label="server address" />
      <Tabs clients={clientsFor(url)} name="client" legend="App" />
      <section>
        <h2>Try the tools here</h2>
        <p className="muted">
          This page makes a test person and calls the live server, exactly as an assistant would. Nothing is delivered.
        </p>
        <Playground />
      </section>
      <section>
        <h2>From a script</h2>
        <p className="muted">
          POST /api/eval/token returns a bearer token for a new test person. For your own account, create one in your
          profile.
        </p>
        <Tabs clients={scriptsFor(url, origin)} name="script" legend="Language" />
      </section>
      <section>
        <h2>REST API</h2>
        <p className="muted">
          What the web app uses. Described in <a href="/api/openapi.json">OpenAPI 3.1</a>.
        </p>
        <RestApi />
      </section>
    </main>
  );
}
