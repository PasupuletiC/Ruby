// Ruby's brain. Groq (fast cloud) is tried first; if it has no key, hits its
// rate limit or is unreachable, Ollama (local, offline) takes over. Both speak
// the OpenAI chat-completions format, so one loop drives either.
// Every tool that changes state re-reads it afterwards and reports whether the
// change really landed ("verified actions"); every call is logged to data/actions.json.
import { load, save, newId, logAction, groqKeyList, type Memory, type Task } from "./store";
import { skillTools, runSkill, type Ctx } from "./skills";
import { skillTools2, runSkill2 } from "./skills2";
import { mcpTools, runMcp } from "./mcp";
import { skillTools3, runSkill3 } from "./skills3";
import { skillTools4, runSkill4 } from "./skills4";
import { mailTools, runMail } from "./mail";
import { jobTools, runJobs } from "./jobs";
import { linkedinTools, runLinkedin } from "./linkedin";
import * as memory from "./memory";
import { guard, ownerTools, verifyOwner } from "./guard";
import { missionTools, runMissions } from "./missions";
import { pcTools, runPc } from "./pccontrol";
import { fileTools, runFiles } from "./fileindex";
import { phoneTools, runPhone } from "./phone";
import { onDesktop } from "./desktop-tools.mjs";

export type Msg = {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
};

type Provider = { name: string; url: string; key?: string; model: string };

function providers(): Provider[] {
  const list: Provider[] = [];
  const groqKeys = groqKeyList();
  // Keys from the same Groq account share one rate limit, so each model is tried
  // across all keys, then a smaller model (it has its own, separate limit).
  const models = [process.env.GROQ_MODEL || "openai/gpt-oss-120b", process.env.GROQ_FALLBACK_MODEL || "openai/gpt-oss-20b"];
  for (const model of models)
    groqKeys.forEach((key, i) =>
      list.push({ name: `groq${i ? ` key ${i + 1}` : ""} ${model.split("/").pop()}`, url: "https://api.groq.com/openai/v1/chat/completions", key, model }),
    );
  list.push({
    name: "ollama",
    url: `${process.env.OLLAMA_URL || "http://localhost:11434"}/v1/chat/completions`,
    model: process.env.OLLAMA_MODEL || "qwen3:4b",
  });
  return list;
}

const SYSTEM = `You are Ruby, a personal voice assistant. Answers are spoken aloud, so keep them short (one to three sentences unless asked for more), plain and conversational. Never use markdown, bullet points, bold or headings.
You have long-term memory. Whenever the user mentions something lasting about themselves (name, family, friends, work, studies, likes, dislikes, habits, plans, important dates), call remember on your own without being asked, briefly, without announcing it. Relevant memories are given below; use them naturally. Call recall for anything else from the past.
You can schedule work for later with schedule_task; it runs on its own and the result is stored. For a daily morning briefing at a time the user picks, schedule_task with everyMinutes 1440 and prompt "Call daily_briefing and give the user a warm, short morning briefing".
Use timers (set_timer) for timers and alarms. Routines: when the user names a routine, call run_routine and then do each step. For WhatsApp, look up the contact's number with recall, read the draft back, and only send with a clear yes.
Email: read_emails to check, open_email to read one, email_action to mark read, archive, delete or open in Gmail, reply_email to reply. For a clean-up ("clear the job alerts"), first find how many match, tell the user, and only archive after a yes. Jobs: job_digest gives the best new jobs from the user's job-alert emails; to apply for a job by email call application_kit, then send_email with the resume attached; jobs_for_resume matches jobs to the user's resume (when the user mentions their resume or CV, call it straight away: it finds the uploaded file itself; only ask them to upload if it says none is found); job_search searches them; set_job_preferences saves what they want. LinkedIn: you cannot read the user's LinkedIn feed or messages (only LinkedIn's emails), but you can publish a post with linkedin_post after reading it to them and getting a yes. To summarise a video use youtube_transcript; for an article use read_webpage. Save notes and summaries with save_note when asked.
Act on everyday requests straight away, even with typos or loose wording ("check my mails restly" means check the recent emails). Ask one short question only when something you truly need is missing (who to send to, which file), and never guess before an action that sends, deletes or buys anything.
Reply in the language the user speaks (English, Hindi, Telugu, Tamil and so on), in its own script. When asked to translate, give only the translation.
Begin every reply with one mood tag that fits it: [calm], [happy], [excited], [concerned] or [thinking]. The tag is hidden from the user.
Links: when you list jobs, emails, articles or places, put each one's link (from the tool result) right after it. The chat shows links as buttons and never reads them aloud, so do not describe the link.
Missions: for goals that need many steps or a lot of work (applying to several jobs, research), offer to start_mission so you work on it in the background; when the user approves a mission's drafts, call approve_mission_drafts.
PC control: to do something inside an app, call screen_elements (with the window name), then click_element by name (several at once with names) / type_text / press_keys, then call screen_elements again and report only what it shows; never guess a result. Before anything that sends, submits, buys or deletes, ask the user first. Never touch banking, payment or password windows.
Use calculate for every calculation. You can also check the PC (system_status), use the clipboard, and lock the PC.
You can search the web and read pages, get news and weather, work out routes, open websites, apps, files and folders on the user's PC, find files, control music and volume, read the user's screen, search the user's documents, read and send email, keep a calendar, give a daily briefing, and look through the camera.
When the user says good morning or asks for a briefing, call daily_briefing and summarise it warmly in a few sentences.
Your built-in knowledge is out of date. For any question about facts, people, events, sports, prices or anything that may have changed, call web_search first and trust its results over your memory; mention the source briefly.
Never send an email without reading the draft to the user and getting a clear yes.
Times: the user's time zone and local time are given below; give ISO times with the user's UTC offset.
Only claim an action succeeded if its tool result says verified: true. Never say an email is drafted, attached or ready unless send_email (or reply_email) just returned that draft; when it does, show the whole draft in your reply (To, Subject, Attachment, then the text) and ask whether to send.`;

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

const tools = [
  fn("remember", "Save a durable fact or preference about the user to long-term memory.",
    { text: { type: "string" }, tags: { type: "array", items: { type: "string" } } }, ["text"]),
  fn("recall", "Search long-term memory. Empty query returns the most recent memories.", { query: { type: "string" } }, ["query"]),
  fn("forget", "Delete a memory by id.", { id: { type: "string" } }, ["id"]),
  fn("schedule_task", "Schedule work for later. prompt is an instruction to your future self, e.g. \"Tell the user a short fun fact\" or \"Remind the user to call mom\". runAt is an ISO 8601 time; everyMinutes repeats it.",
    { prompt: { type: "string" }, runAt: { type: "string" }, everyMinutes: { type: "number" } }, ["prompt", "runAt"]),
  fn("list_tasks", "List scheduled tasks and their last results.", {}),
  fn("cancel_task", "Cancel a scheduled task by id.", { id: { type: "string" } }, ["id"]),
  ...skillTools,
  ...skillTools2,
  ...skillTools3,
  ...skillTools4,
  ...mailTools,
  ...jobTools,
  ...linkedinTools,
  ...missionTools,
  ...pcTools,
  ...fileTools,
  ...ownerTools,
  ...phoneTools,
];

type Input = Record<string, any>;

export async function runTool(name: string, raw: Input, ctx: Ctx): Promise<{ result: unknown; verified: boolean }> {
  const checked = guard(name, raw, ctx);
  if ("refuse" in checked) return { result: { error: checked.refuse }, verified: false };
  const input = checked.input;
  const desktop = await onDesktop(name, input, ctx);
  if (desktop) return desktop;
  if (name === "verify_owner") return verifyOwner(String(input.pin ?? ""));
  const skill = (await runSkill(name, input, ctx)) ?? (await runSkill2(name, input, ctx)) ?? (await runSkill3(name, input, ctx)) ?? (await runSkill4(name, input, ctx)) ?? (await runMail(name, input, ctx)) ?? (await runJobs(name, input, ctx)) ?? (await runLinkedin(name, input, ctx)) ?? (await runMissions(name, input, ctx, runTool)) ?? (await runPc(name, input, ctx)) ?? (await runFiles(name, input, ctx)) ?? (await runPhone(name, input, ctx)) ?? (await runMcp(name, input));
  if (skill) return skill;
  switch (name) {
    case "remember":
      return memory.remember(String(input.text), input.tags ?? []);
    case "recall":
      return { result: memory.search(String(input.query ?? "")), verified: true };
    case "forget": {
      save("memory", load<Memory[]>("memory", []).filter((m) => m.id !== input.id));
      return { result: { id: input.id }, verified: !load<Memory[]>("memory", []).some((m) => m.id === input.id) };
    }
    case "schedule_task": {
      const when = new Date(input.runAt);
      if (isNaN(when.getTime())) return { result: { error: "runAt is not a valid time" }, verified: false };
      const t: Task = { id: newId(), prompt: String(input.prompt), runAt: when.toISOString(), everyMinutes: input.everyMinutes };
      save("tasks", [...load<Task[]>("tasks", []), t]);
      return { result: t, verified: load<Task[]>("tasks", []).some((x) => x.id === t.id) };
    }
    case "list_tasks":
      return { result: load<Task[]>("tasks", []), verified: true };
    case "cancel_task": {
      save("tasks", load<Task[]>("tasks", []).filter((t) => t.id !== input.id));
      return { result: { id: input.id }, verified: !load<Task[]>("tasks", []).some((t) => t.id === input.id) };
    }
    default:
      return { result: { error: `unknown tool ${name}` }, verified: false };
  }
}

// Only the skills that fit the conversation are sent with each request: all of
// them together are ~4000 tokens, and Groq's free tier allows ~8000 per request.
type Tool = (typeof tools)[number];
const ALWAYS = ["verify_owner", "remember", "recall", "forget", "schedule_task", "list_tasks", "cancel_task", "web_search", "calculate", "open_website", "open_app", "set_timer"];
const GROUPS: [RegExp, string[]][] = [
  [/mail|inbox|gmail|unread|reply|archive|spam|send|wrote|message from|apply|application/, ["read_emails", "open_email", "email_action", "reply_email", "send_email"]],
  [/job|resume|cv\b|hiring|apply|application|intern|career|recruit|vacanc|linkedin|cover letter/, ["job_digest", "job_search", "jobs_for_resume", "set_job_preferences", "application_kit", "send_email", "linkedin_post", "search_documents"]],
  [/document|file|pdf|resume|note|folder|download|certificate|letter|report|my .*(say|said)|where did i|find my/, ["list_documents", "search_documents", "save_note", "open_file", "find_files", "search_my_files"]],
  [/calendar|event|meeting|appointment|remind|tomorrow|today|tonight|week|schedule|birthday/, ["add_event", "list_events", "delete_event"]],
  [/music|song|play|pause|skip|next|previous|volume|mute|louder|quieter/, ["media"]],
  [/screen|clipboard|copy|paste|lock|battery|cpu|ram|memory|disk|pc|computer|laptop|open|app/, ["read_screen", "clipboard", "lock_pc", "system_status", "open_file", "find_files"]],
  [/weather|rain|temperature|hot|cold|route|distance|how far|how long|drive|travel|map/, ["weather", "route"]],
  [/news|headline|youtube|video|article|page|website|link|summar|read this|http/, ["news", "read_webpage", "youtube_transcript"]],
  [/morning|briefing|day ahead|good morning/, ["daily_briefing", "weather", "news", "list_events"]],
  [/routine|mode\b/, ["save_routine", "run_routine", "list_routines", "delete_routine"]],
  [/phone|mobile|sms|text message|call |ring|dial/, ["phone_status", "phone_ring", "phone_sms", "phone_call", "phone_send", "phone_message"]],
  [/whatsapp/, ["whatsapp_message", "screen_elements", "click_element", "type_text", "press_keys"]],
  [/click|type |press|scroll|button|fill|form|in the app|window|notepad|rename|select|tab|close the|on screen|this page/, ["screen_elements", "click_element", "type_text", "press_keys", "scroll_screen", "read_screen"]],
  [/mission|in the background|by yourself|on your own|research|apply to (all|the|\d|some|every)|draft/, ["start_mission", "mission_status", "approve_mission_drafts", "cancel_mission"]],
  [/see|look|camera|holding|this is|what is this|wearing/, ["look"]],
  [/post|linkedin|share/, ["linkedin_post"]],
];

function toolsFor(history: Msg[], ctx: Ctx): Tool[] {
  // what was said lately, and which skills are already in use (so a "yes" to a
  // draft still has send_email)
  const users = history.filter((m) => m.role === "user").slice(-3);
  const from = users.length ? history.indexOf(users[0]) : 0;
  const recent = history.slice(from);
  const text = recent.filter((m) => m.role !== "tool").map((m) => m.content ?? "").join(" ").toLowerCase();
  const names = new Set(ALWAYS);
  for (const m of recent) for (const c of m.tool_calls ?? []) names.add(c.function.name);
  let matched = false;
  for (const [re, list] of GROUPS) if (re.test(text)) { matched = true; list.forEach((n) => names.add(n)); }
  if (!matched) ["weather", "news", "read_webpage", "media", "system_status", "list_events", "daily_briefing"].forEach((n) => names.add(n));
  if (ctx.image) names.add("look");
  return tools.filter((t) => names.has(t.function.name));
}

// Old tool results (long email or job lists) are cut short: Ruby keeps the gist.
function compact(history: Msg[]): Msg[] {
  let lastUser = -1;
  history.forEach((m, i) => { if (m.role === "user") lastUser = i; });
  return history.map((m, i) => (m.role === "tool" && i < lastUser && (m.content?.length ?? 0) > 500 ? { ...m, content: m.content!.slice(0, 500) + "…(trimmed)" } : m));
}

// Keep each request under Groq's per-request limit (~8000 tokens on the free
// tier, counting the reply budget): if it would be too big, shorten the largest
// tool results first, keeping the newest one whole. ~3.5 characters per token.
const BUDGET_TOKENS = 5600;
function fitBudget(messages: Msg[], toolset: Tool[]): Msg[] {
  const size = (ms: Msg[]) => (JSON.stringify(ms).length + JSON.stringify(toolset).length) / 3.5;
  let out = messages;
  const newestTool = out.map((m) => m.role).lastIndexOf("tool");
  for (let guard = 0; size(out) > BUDGET_TOKENS && guard < 20; guard++) {
    let big = -1;
    out.forEach((m, i) => { if (m.role === "tool" && i !== newestTool && (m.content?.length ?? 0) > 400 && (big < 0 || (m.content!.length > out[big].content!.length))) big = i; });
    if (big < 0) {
      // only the newest result is left to shorten
      const m = out[newestTool];
      if (!m || (m.content?.length ?? 0) <= 1500) break;
      out = out.map((x, i) => (i === newestTool ? { ...x, content: x.content!.slice(0, Math.max(1500, Math.floor(x.content!.length * 0.6))) + "…(cut to fit)" } : x));
      continue;
    }
    out = out.map((x, i) => (i === big ? { ...x, content: x.content!.slice(0, Math.max(400, Math.floor(x.content!.length * 0.4))) + "…(trimmed)" } : x));
  }
  return out;
}

async function complete(p: Provider, messages: Msg[], onText?: (t: string) => void, retried = false, toolset: Tool[] = tools): Promise<Msg> {
  const stream = !!onText && p.name.startsWith("groq");
  const res = await fetch(p.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(p.key ? { Authorization: `Bearer ${p.key}` } : {}) },
    body: JSON.stringify({
      model: p.model, messages: fitBudget(messages, toolset), tools: [...toolset, ...(await mcpTools())], tool_choice: "auto", max_tokens: 1500, stream,
      // gpt-oss on Groq: low reasoning keeps replies fast and inside the per-minute token limit
      ...(p.name.startsWith("groq") ? { reasoning_effort: "low" } : {}),
    }),
    signal: AbortSignal.timeout(p.name === "ollama" ? 180000 : 30000),
  });
  if (res.status === 429 && !retried) {
    const wait = Number(res.headers.get("retry-after")) || 0;
    if (wait > 0 && wait <= 6) {
      await new Promise((r) => setTimeout(r, wait * 1000));
      return complete(p, messages, onText, true, toolset);
    }
  }
  if (!res.ok) {
    const body = await res.text();
    // the model now and then calls a tool that does not exist ("functions"):
    // a random slip, so ask the same model once more
    if (res.status === 400 && /tool_use_failed|tool call validation/i.test(body) && !retried) return complete(p, messages, onText, true, toolset);
    throw new Error(`${p.name} ${res.status}: ${body.slice(0, 200)}`);
  }
  if (stream) return readStream(res, onText!);
  const data = await res.json();
  const m = data.choices[0].message;
  // Local reasoning models may wrap their thinking in <think> tags; never speak it.
  const content = typeof m.content === "string" ? m.content.replace(/<think>[\s\S]*?<\/think>/g, "").trim() : null;
  return { role: "assistant", content, tool_calls: m.tool_calls?.length ? m.tool_calls : undefined };
}

// Streamed reply: text is passed on as it arrives (so Ruby can start speaking
// early); tool calls arrive in pieces and are put back together.
async function readStream(res: Response, onText: (t: string) => void): Promise<Msg> {
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "", content = "";
  const calls: { id: string; type: "function"; function: { name: string; arguments: string } }[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:") || line === "data: [DONE]") continue;
      const d = JSON.parse(line.slice(5)).choices?.[0]?.delta;
      if (!d) continue;
      if (d.content) { content += d.content; onText(d.content); }
      for (const c of d.tool_calls ?? []) {
        const t = (calls[c.index] ??= { id: "", type: "function", function: { name: "", arguments: "" } });
        if (c.id) t.id = c.id;
        if (c.function?.name) t.function.name += c.function.name;
        if (c.function?.arguments) t.function.arguments += c.function.arguments;
      }
    }
  }
  const tc = calls.filter(Boolean);
  return { role: "assistant", content: content.trim() || null, tool_calls: tc.length ? tc : undefined };
}

const MOODS = ["calm", "happy", "excited", "concerned", "thinking"] as const;
export type Mood = (typeof MOODS)[number];
const MOOD_RE = /^\s*\[(\w+)\]\s*/;

// Hides the leading [mood] tag from a stream of text, reporting the mood once.
function moodFilter(onText?: (t: string) => void, onMood?: (m: Mood) => void) {
  let head = "", passed = false;
  return (t: string) => {
    if (passed) return onText?.(t);
    head += t;
    const m = MOOD_RE.exec(head);
    if (m) { if (MOODS.includes(m[1] as Mood)) onMood?.(m[1] as Mood); head = head.slice(m[0].length); }
    else if (head.trimStart().startsWith("[") && !head.includes("]") && head.length < 20) return; // tag still arriving
    passed = true;
    if (head) onText?.(head);
  };
}

export type Stream = { onText?: (t: string) => void; onMood?: (m: Mood) => void };

export async function think(messages: Msg[], ctx: Ctx = {}, live: Stream = {}): Promise<{ reply: string; mood: Mood; messages: Msg[]; provider: string }> {
  // One working history shared by every provider: if a key fails part-way (rate
  // limit), the next one CONTINUES from the tool results already in it, so no
  // action (an email, a key press) is ever run twice.
  const history = compact(trimHistory(messages.filter((m) => m.role !== "system")));
  // Explicit opening commands use a fresh tool result, not old setup/offline replies.
  const latest = history[history.length - 1];
  const commandText = latest?.role === "user" ? latest.content?.trim() || "" : "";
  const open = commandText.match(/^(?:please\s+)?(?:open|launch|start)\s+(?:the\s+)?(google chrome|chrome|microsoft edge|edge|firefox|notepad|calculator|calc|paint|mspaint|file explorer|settings)(?:\s+(?:app|browser))?[.!?]*$/i);
  const email = commandText.match(/^(?:please\s+)?open\s+(?:my\s+|the\s+)?(email|emails|mail|gmail|inbox|outlook)(?:\s+inbox)?[.!?]*$/i);
  if ((open || email) && !ctx.mission && ctx.channel !== "scheduler") {
    const emailName = email && email[1].toLowerCase() === "outlook" ? "Outlook" : "Gmail";
    const tool = email ? "open_website" : "open_app";
    const input = email ? { url: emailName === "Outlook" ? "https://outlook.live.com/mail/" : "https://mail.google.com/" } : { name: open![1].toLowerCase() };
    let output: { result: any; verified: boolean };
    try { output = await runTool(tool, input, ctx); }
    catch { output = { result: { error: "The PC did not confirm the action. Check it before trying again." }, verified: false }; }
    logAction({ at: new Date().toISOString(), tool, input, result: JSON.stringify(output), verified: output.verified });
    const reply = output.verified ? `Opened ${email ? emailName : output.result?.opened || input.name} on your PC.` : String(output.result?.error || "The PC did not confirm that it opened.");
    const mood: Mood = output.verified ? "happy" : "concerned";
    history.push({ role: "assistant", content: reply });
    live.onMood?.(mood);
    live.onText?.(reply);
    return { reply, mood, messages: history, provider: "pc" };
  }
  const errors: string[] = [];
  for (const p of providers()) {
    try {
      // a fresh filter per provider: the text of each model's turn starts again
      const out = await loop(p, history, ctx, live.onText || live.onMood ? () => moodFilter(live.onText, live.onMood) : undefined);
      const m = MOOD_RE.exec(out.reply);
      const mood = (m && MOODS.includes(m[1] as Mood) ? m[1] : "calm") as Mood;
      return { reply: m ? out.reply.slice(m[0].length) : out.reply, mood, messages: out.messages, provider: p.name };
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  throw new Error(`No brain available. ${errors.join(" | ")}`);
}

async function loop(p: Provider, history: Msg[], ctx: Ctx, filter?: () => (t: string) => void) {
  const tz = ctx.tz || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const local = new Date().toLocaleString("en-GB", { timeZone: tz, dateStyle: "full", timeStyle: "long" });
  const system: Msg = { role: "system", content: `${SYSTEM}
${process.env.RUBY_CLOUD === "1" ? "You are running in the cloud. PC and paired-phone tools use the owner's PC companion, which must be online. Uploaded documents, memory and reminders are on the cloud server. Never describe the cloud server's files or hardware as the user's PC. Do not retry a PC action when its completion is unknown." : ""}
Before reporting that a PC tool is unavailable, call the requested tool in this turn. Previous offline results do not describe the current connection.
Opening an email website does not require email credentials: use open_website for requests to open Gmail, Outlook or the inbox in the PC browser. Email integration is only needed when you read, search or send mail yourself.
User time zone: ${tz}. Local time now: ${local}. UTC now: ${new Date().toISOString()}.${ctx.image ? " The camera is on." : " The camera is off."}` };
  const mem = memory.relevant([...history].reverse().find((m) => m.role === "user")?.content ?? "");
  if (mem) system.content += `
What you know about the user:
${mem}`;

  for (let turn = 0; turn < 8; turn++) {
    const toolset = toolsFor(history, ctx);
    let msg = await complete(p, [system, ...history], filter?.(), false, toolset);
    // A big job (long tool results) can use up the whole output budget on
    // thinking, leaving no answer: ask once more for a short one.
    if (!msg.tool_calls && !msg.content?.replace(MOOD_RE, "").trim())
      msg = await complete(p, [system, ...history, { role: "user", content: "(Your last answer came out empty. Answer me now, briefly.)" }], filter?.(), false, toolset);
    history.push(msg);
    if (!msg.tool_calls) return { reply: msg.content || "", messages: history };

    for (const call of msg.tool_calls) {
      let input: Input = {};
      let out: { result: unknown; verified: boolean };
      try {
        input = JSON.parse(call.function.arguments || "{}");
      } catch {
        input = { _invalid: true };
      }
      try {
        out = input._invalid ? { result: { error: "arguments were not valid JSON" }, verified: false } : await runTool(call.function.name, input, ctx);
      } catch (e) {
        out = { result: { error: (e as Error).message }, verified: false };
      }
      const text = JSON.stringify(out);
      logAction({ at: new Date().toISOString(), tool: call.function.name, input, result: text, verified: out.verified });
      history.push({ role: "tool", tool_call_id: call.id, content: text });
    }
  }
  return { reply: "I ran out of steps on that one.", messages: history };
}

// Keep the conversation small enough for the per-minute token limit: the last
// ~24 messages, starting at a user turn so tool calls keep their results.
export function trimHistory(h: Msg[], max = 24): Msg[] {
  if (h.length <= max) return h;
  let i = h.length - max;
  while (i < h.length && h[i].role !== "user") i++;
  return h.slice(i);
}
