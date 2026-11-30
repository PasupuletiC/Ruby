// MCP: plug any MCP server into Ruby. List servers in mcp.json (same format as
// Claude Desktop):
//   { "mcpServers": {
//       "files":  { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "C:/Users/NGC/Documents"] },
//       "remote": { "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer ..." } } } }
// Their tools appear to the brain as mcp_<server>_<tool>. Every tool's schema is
// sent with each request, so keep servers few (Groq free tier: 8000 tokens/min).
import fs from "fs";
import path from "path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

type ServerCfg = { command?: string; args?: string[]; env?: Record<string, string>; url?: string; headers?: Record<string, string>; disabled?: boolean };
type Tool = { type: "function"; function: { name: string; description: string; parameters: object } };
type Entry = { client: Client; tool: string };

const g = globalThis as { __rubyMcp?: Promise<{ tools: Tool[]; map: Map<string, Entry> }> };

const safe = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, "_");

async function connect() {
  const tools: Tool[] = [];
  const map = new Map<string, Entry>();
  // Local MCP configurations may launch programs or include PC credentials.
  if (process.env.RUBY_CLOUD === "1") return { tools, map };
  let cfg: Record<string, ServerCfg> = {};
  try {
    cfg = JSON.parse(fs.readFileSync(path.join(process.cwd(), "mcp.json"), "utf8")).mcpServers ?? {};
  } catch {
    return { tools, map };
  }
  await Promise.all(Object.entries(cfg).filter(([, c]) => !c.disabled).map(async ([server, c]) => {
    try {
      const client = new Client({ name: "ruby", version: "1.0.0" });
      const transport = c.url
        ? new StreamableHTTPClientTransport(new URL(c.url), { requestInit: { headers: c.headers ?? {} } })
        // On Windows, npx is npx.cmd and needs a shell to start.
        : new StdioClientTransport({ command: process.platform === "win32" && c.command === "npx" ? "npx.cmd" : c.command!, args: c.args ?? [], env: { ...(process.env as Record<string, string>), ...(c.env ?? {}) }, stderr: "ignore" });
      await client.connect(transport);
      for (const t of (await client.listTools()).tools) {
        const name = `mcp_${safe(server)}_${safe(t.name)}`.slice(0, 64);
        map.set(name, { client, tool: t.name });
        tools.push({ type: "function", function: { name, description: `[${server}] ${(t.description ?? "").slice(0, 300)}`, parameters: t.inputSchema ?? { type: "object", properties: {} } } });
      }
      console.log(`[ruby] MCP ${server}: ${map.size} tools`);
    } catch (e) {
      console.error(`[ruby] MCP ${server} failed: ${(e as Error).message}`);
    }
  }));
  return { tools, map };
}

const ready = () => (g.__rubyMcp ??= connect());

export async function mcpTools() {
  return (await ready()).tools;
}

export async function runMcp(name: string, input: Record<string, unknown>) {
  if (!name.startsWith("mcp_")) return null;
  const e = (await ready()).map.get(name);
  if (!e) return null;
  const r: any = await e.client.callTool({ name: e.tool, arguments: input });
  const text = (r.content ?? []).map((c: any) => (c.type === "text" ? c.text : `[${c.type}]`)).join("\n").slice(0, 4000);
  return { result: r.isError ? { error: text } : text, verified: !r.isError };
}
