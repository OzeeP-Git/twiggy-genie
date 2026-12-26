import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { baseUrl, getToken } from './client.ts';

export interface ToolReply {
  ok: boolean;
  data: any;
  code: string | null;
  text: string;
}
/** A plain MCP client, the way any other assistant connects. era 'legacy' speaks the 2025 handshake, 'auto' the 2026 one. */
export async function connect(token: string, era: 'auto' | 'legacy' = 'auto') {
  const client = new Client({ name: 'twiggy-evals', version: '1.0.0' }, { versionNegotiation: { mode: era } });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  await client.listTools(); // from here on the client checks every result against its output schema
  return {
    client,
    async call(name: string, args: Record<string, unknown> = {}): Promise<ToolReply> {
      const res = await client.callTool({ name, arguments: args });
      const text = (res.content as { text?: string }[])[0]?.text ?? '';
      let code: string | null = null;
      if (res.isError)
        try {
          code = JSON.parse(text).error.code;
        } catch {
          code = 'SCHEMA';
        }
      return { ok: !res.isError, data: res.structuredContent, code, text };
    },
  };
}
export const connectAs = async (profile: object, era?: 'auto' | 'legacy') => connect(await getToken(profile), era);
