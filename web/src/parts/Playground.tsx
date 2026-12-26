import { useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import { blankProfile, ProfileFields, toBody } from './ProfileFields.tsx';
import { Notice, useAttempt } from './ui.tsx';

interface Field {
  type?: string;
  enum?: string[];
  description?: string;
  items?: { type?: string };
}
interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: { properties?: Record<string, Field>; required?: string[] };
}
interface Answer {
  ms: number;
  ok: boolean;
  body: string;
}
const START: Record<string, Record<string, string>> = {
  search_restaurants: { query: 'masala dosa' },
  get_menu: { restaurant_id: 'R001' },
  plan_group_meal: { guests: '[{"count":2},{"count":1,"diet":"jain"}]' },
  add_to_cart: { dish_id: 'D0001' },
  update_cart_item: { dish_id: 'D0001', quantity: '2' },
};

/** Calls the MCP server from the browser with a token of its own, without any library: it is JSON over HTTP. */
export function Playground() {
  const [profile, setProfile] = useState(blankProfile);
  const [token, setToken] = useState<string | null>(null);
  const [tools, setTools] = useState<Tool[]>([]);
  const [name, setName] = useState('search_restaurants');
  const [values, setValues] = useState<Record<string, string>>(START.search_restaurants!);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const { problem, busy, attempt } = useAttempt();

  const rpc = async (bearer: string, method: string, params: object = {}) => {
    const { result, error } = await api('/mcp', {
      body: { jsonrpc: '2.0', id: 1, method, params },
      headers: { Authorization: `Bearer ${bearer}` },
    });
    if (error) throw new Error(error.message);
    return result;
  };
  const start = (e: FormEvent) => {
    e.preventDefault();
    void attempt(async () => {
      const { token: fresh } = await api('/api/eval/token', { body: toBody(profile) });
      setTools((await rpc(fresh, 'tools/list')).tools);
      setToken(fresh);
    });
  };
  const call = (e: FormEvent) => {
    e.preventDefault();
    void attempt(async () => {
      const started = performance.now();
      const result = await rpc(token!, 'tools/call', { name, arguments: given(tool!, values) });
      const ms = Math.round(performance.now() - started);
      const body = result.structuredContent ?? JSON.parse(result.content[0].text);
      setAnswer({ ms, ok: !result.isError, body: JSON.stringify(body, null, 2) });
      // Hand over the id the next step needs, as an assistant would.
      if (body.confirmation_id) START.place_order = { confirmation_id: body.confirmation_id };
    });
  };
  const choose = (next: string) => {
    setName(next);
    setValues(START[next] ?? {});
    setAnswer(null);
  };

  if (!token) {
    return (
      <form className="card" onSubmit={start}>
        <ProfileFields value={profile} onChange={setProfile} />
        {problem && <Notice>{problem}</Notice>}
        <button className="primary" disabled={busy}>
          Start as this person
        </button>
      </form>
    );
  }
  const tool = tools.find((t) => t.name === name);
  const required = tool?.inputSchema.required ?? [];
  return (
    <form className="card playground" onSubmit={call}>
      <label className="field">
        Tool
        <select value={name} onChange={(e) => choose(e.target.value)}>
          {tools.map((t) => (
            <option key={t.name}>{t.name}</option>
          ))}
        </select>
      </label>
      <p className="muted">{tool?.description}</p>
      <div className="fields">
        {Object.entries(tool?.inputSchema.properties ?? {}).map(([key, field]) => (
          <label key={key} className="field">
            <span>
              {key}
              {required.includes(key) && <em> required</em>}
            </span>
            <Input field={field} value={values[key] ?? ''} onChange={(v) => setValues({ ...values, [key]: v })} />
            {field.description && <small>{field.description}</small>}
          </label>
        ))}
      </div>
      {problem && <Notice>{problem}</Notice>}
      <button className="primary" disabled={busy}>
        Call {name}
      </button>
      {answer && (
        <div role="status">
          <p className={answer.ok ? 'ok' : 'warn'}>
            {answer.ok ? 'Answered' : 'Refused'} in {answer.ms} ms
          </p>
          <pre tabIndex={0}>{answer.body}</pre>
        </div>
      )}
    </form>
  );
}

function Input({ field, value, onChange }: { field: Field; value: string; onChange: (value: string) => void }) {
  const options = field.type === 'boolean' ? ['true', 'false'] : field.enum;
  if (options) {
    return (
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Not given</option>
        {options.map((o) => (
          <option key={o}>{o}</option>
        ))}
      </select>
    );
  }
  const number = field.type === 'number' || field.type === 'integer';
  return <input value={value} inputMode={number ? 'decimal' : 'text'} onChange={(e) => onChange(e.target.value)} />;
}

/** Turns what was typed into arguments of the right type. Lists can be written with commas, or as JSON. */
function given(tool: Tool, values: Record<string, string>): Record<string, unknown> {
  const fields = tool.inputSchema.properties ?? {};
  const typed = Object.entries(values).filter(([key, value]) => value.trim() && fields[key]);
  return Object.fromEntries(
    typed.map(([key, value]) => {
      const { type, items } = fields[key]!;
      if (type === 'number' || type === 'integer') return [key, Number(value)];
      if (type === 'boolean') return [key, value === 'true'];
      if (type !== 'array') return [key, value];
      return [key, items?.type === 'object' ? JSON.parse(value) : value.split(',').map((v) => v.trim())];
    }),
  );
}
