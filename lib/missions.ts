// Missions: a goal Ruby works on by herself in the background, a few steps at a
// time, then reports back. Inside a mission nothing is sent, posted, deleted or
// clicked (see guard.ts): emails and posts become drafts, which the user can
// approve together afterwards with approve_mission_drafts.
import { load, save, newId } from "./store";
import type { Ctx } from "./skills";
import type { Msg } from "./brain";

type Out = { result: unknown; verified: boolean };
type Draft = { tool: string; input: Record<string, any>; summary: string; sent?: boolean };
export type Mission = { id: string; goal: string; status: "running" | "done" | "failed" | "cancelled"; created: string; rounds: number; history: Msg[]; report?: string; drafts: Draft[]; errors?: number };

const fn = (name: string, description: string, properties: Record<string, any>, required: string[] = []) => ({
  type: "function" as const,
  function: {
    name, description,
    parameters: {
      type: "object", required,
      properties: Object.fromEntries(Object.entries(properties).map(([k, v]) => [k, required.includes(k) ? v : { ...v, type: [v.type, "null"] }])),
    },
  },
});

export const missionTools = [
  fn("start_mission", "Start a background mission for a goal that needs many steps (e.g. \"apply to the 5 best matching jobs this week\", \"research the best laptops under 60k and save a note\"). Ruby works on it by herself and reports back; anything to send or post becomes a draft for the user to approve.",
    { goal: { type: "string" } }, ["goal"]),
  fn("mission_status", "Show missions: their progress, report and the drafts waiting for approval.", { id: { type: "string" } }),
  fn("approve_mission_drafts", "Send / post drafts a mission prepared. Only after the user clearly said yes to them. which: draft numbers (1-based), or empty for all.",
    { id: { type: "string" }, which: { type: "array", items: { type: "number" } } }, ["id"]),
  fn("cancel_mission", "Stop a running mission.", { id: { type: "string" } }, ["id"]),
];

const MAX_ROUNDS = 5;
const all = () => load<Mission[]>("missions", []);
const put = (m: Mission) => save("missions", [...all().filter((x) => x.id !== m.id), m].slice(-30));
const find = (id?: string) => { const list = all(); return (id && list.find((m) => m.id === id || m.id.startsWith(id))) || list.filter((m) => m.status !== "cancelled").at(-1); };

const brief = (m: Mission) => ({
  id: m.id, goal: m.goal, status: m.status, rounds: m.rounds, report: m.report,
  drafts: m.drafts.map((d, n) => ({ number: n + 1, what: d.summary, sent: !!d.sent })),
});

// Drafts are the confirmable tool calls the mission made with confirmed: false.
function collectDrafts(history: Msg[]): Draft[] {
  const out: Draft[] = [];
  for (const m of history) for (const c of m.tool_calls ?? []) {
    if (!["send_email", "reply_email", "linkedin_post", "whatsapp_message"].includes(c.function.name)) continue;
    let input: Record<string, any> = {};
    try { input = JSON.parse(c.function.arguments || "{}"); } catch { continue; }
    const res = history.find((h) => h.role === "tool" && h.tool_call_id === c.id)?.content ?? "";
    if (!/needsConfirmation/.test(res)) continue; // refused or broken: not a real draft
    const summary = c.function.name === "send_email" ? `Email to ${input.to}: ${input.subject}${input.attach?.length ? ` (attached: ${input.attach.join(", ")})` : ""}`
      : c.function.name === "reply_email" ? `Reply to email ${input.id}` : c.function.name === "linkedin_post" ? `LinkedIn post: ${String(input.text).slice(0, 60)}…` : `WhatsApp to ${input.phone || "a chat"}`;
    out.push({ tool: c.function.name, input, summary });
  }
  // the newest draft of the same email wins (the mission may have revised it)
  const seen = new Map<string, Draft>();
  for (const d of out) seen.set(`${d.tool}|${d.input.to ?? d.input.id ?? d.input.phone ?? ""}|${d.input.subject ?? ""}`, d);
  return [...seen.values()];
}

// One step of the oldest running mission; called by the scheduler at most once a minute.
let lastStep = 0;
export async function stepMissions(think: (m: Msg[], ctx: Ctx) => Promise<{ reply: string; messages: Msg[] }>, notify: (t: string) => void) {
  if (Date.now() - lastStep < 60000) return;
  const m = all().find((x) => x.status === "running");
  if (!m) return;
  lastStep = Date.now();
  const prompt: Msg = m.rounds === 0
    ? { role: "user", content: `[Background mission ${m.id}] Goal: ${m.goal}\nWork on it step by step with your tools. You cannot send, post, delete or control the PC here: prepare drafts instead: make EVERY email with send_email confirmed=false (one call per email; a draft you only describe does not exist). When the goal is done, reply starting with "MISSION COMPLETE:" and a short report (what you did, what is ready to approve). If there is more to do, reply starting with "CONTINUE:" and what is left.` }
    : { role: "user", content: "[Mission] Continue with what is left. Remember: start your reply with MISSION COMPLETE: or CONTINUE:." };
  try {
    const out = await think([...m.history, prompt], { mission: m.id, channel: "scheduler" });
    m.history = out.messages.slice(-40);
    m.rounds++;
    m.drafts = collectDrafts(m.history);
    const done = /MISSION COMPLETE:/i.test(out.reply) || m.rounds >= MAX_ROUNDS;
    if (done) {
      m.status = "done";
      m.report = out.reply.replace(/^\s*MISSION COMPLETE:\s*/i, "").trim();
      // the report always states the drafts that really exist
      m.report += m.drafts.length ? `\nReady to approve: ${m.drafts.map((d, n) => `${n + 1}) ${d.summary}`).join("; ")}.` : "\nNo drafts were made.";
      put(m);
      notify(`Mission done: ${m.goal}. ${m.report.slice(0, 200)}${m.drafts.length ? ` ${m.drafts.length} draft${m.drafts.length > 1 ? "s" : ""} ready for you to approve.` : ""}`);
    } else put(m);
  } catch (e) {
    // busy (rate limit) or a glitch: wait and try again on a later minute; give up after 4
    m.errors = (m.errors ?? 0) + 1;
    if (m.errors >= 4) {
      m.status = "failed";
      m.report = (e as Error).message.slice(0, 300);
      notify(`Mission stopped: ${m.goal}. I kept hitting errors; try again later.`);
    }
    put(m);
    lastStep = Date.now() + 60000; // back off: next try in ~2 minutes
  }
}

async function approve(i: Record<string, any>, ctx: Ctx, run: (name: string, input: Record<string, any>, ctx: Ctx) => Promise<Out>): Promise<Out> {
  const m = find(i.id);
  if (!m) return { result: { error: "no such mission" }, verified: false };
  const which = Array.isArray(i.which) && i.which.length ? i.which.map(Number) : m.drafts.map((_, n) => n + 1);
  const results = [];
  for (const n of which) {
    const d = m.drafts[n - 1];
    if (!d || d.sent) continue;
    const r = await run(d.tool, { ...d.input, confirmed: true }, ctx); // goes through the guard again
    if (r.verified) d.sent = true;
    results.push({ number: n, what: d.summary, done: r.verified, ...(r.verified ? {} : { error: r.result }) });
  }
  put(m);
  return { result: { results }, verified: results.length > 0 && results.every((r) => r.done) };
}

export async function runMissions(name: string, i: Record<string, any>, ctx: Ctx, run: (name: string, input: Record<string, any>, ctx: Ctx) => Promise<Out>): Promise<Out | null> {
  switch (name) {
    case "start_mission": {
      const m: Mission = { id: newId(), goal: String(i.goal), status: "running", created: new Date().toISOString(), rounds: 0, history: [], drafts: [] };
      put(m);
      return { result: { started: m.id, goal: m.goal, note: "It runs in the background; the user gets a notification when it is done." }, verified: all().some((x) => x.id === m.id) };
    }
    case "mission_status": {
      const m = i.id ? find(i.id) : undefined;
      return { result: m ? brief(m) : all().slice(-5).reverse().map(brief), verified: true };
    }
    case "approve_mission_drafts": return approve(i, ctx, run);
    case "cancel_mission": {
      const m = find(i.id);
      if (!m) return { result: { error: "no such mission" }, verified: false };
      m.status = "cancelled";
      put(m);
      return { result: { cancelled: m.goal }, verified: find(m.id)?.status === "cancelled" };
    }
    default: return null;
  }
}
