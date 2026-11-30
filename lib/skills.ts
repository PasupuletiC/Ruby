// Ruby's outside-world skills: web + news, opening things on this PC, email,
// calendar and camera vision. Each returns { result, verified } like the core tools.
import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { load, save, newId, groqKeyList, type Task } from "./store";
import { mailErrorMessage } from "./mail-error";

export type Ctx = { image?: string; tz?: string; mission?: string; channel?: "pc" | "phone" | "telegram" | "scheduler" };
type Out = { result: unknown; verified: boolean };
type Input = Record<string, any>;

const fn = (name: string, description: string, properties: Record<string, any>, required: string[] = []) => ({
  type: "function" as const,
  function: {
    name, description,
    parameters: {
      type: "object", required,
      // optional fields may come back as null, so allow it in the schema
      properties: Object.fromEntries(Object.entries(properties).map(([k, v]) => [k, required.includes(k) ? v : { ...v, type: [v.type, "null"] }])),
    },
  },
});

export const skillTools = [
  fn("web_search", "Search the internet. Returns titles, links and snippets.", { query: { type: "string" } }, ["query"]),
  fn("read_webpage", "Read the main text of a web page (use after web_search for details).", { url: { type: "string" } }, ["url"]),
  fn("news", "Latest news headlines, optionally about a topic.", { topic: { type: "string" } }),
  fn("open_website", "Open a website in the user's browser on this PC. Also use for WhatsApp: https://wa.me/<number>?text=<urlencoded text> (the user presses send).",
    { url: { type: "string" } }, ["url"]),
  fn("open_app", "Open an installed app on this PC by name, e.g. Notepad, Calculator, Spotify, Chrome, VS Code, Settings.", { name: { type: "string" } }, ["name"]),
  fn("open_file", "Open a file or folder on this PC. Accepts a full path or a known folder: Desktop, Documents, Downloads, Pictures, Music, Videos.",
    { path: { type: "string" } }, ["path"]),
  fn("find_files", "Find files by name in the user's Desktop, Documents, Downloads, Pictures, Music and Videos.", { name: { type: "string" } }, ["name"]),
  fn("send_email", "Send an email from the user's account. attach: names of the user's saved documents to attach (e.g. resume). FIRST call with confirmed=false to show the draft, read it to the user and ask; only call with confirmed=true after they clearly say yes.",
    { to: { type: "string" }, subject: { type: "string" }, body: { type: "string" }, attach: { type: "array", items: { type: "string" } }, confirmed: { type: "boolean" } }, ["to", "subject", "body", "confirmed"]),
  fn("read_emails", "Check the inbox now (always call it fresh; never reuse an earlier list). Returns the newest emails with sender, subject, local time, id and the start of the text, so you can summarise them directly. search filters by sender or subject words.",
    { count: { type: "number" }, unreadOnly: { type: "boolean" }, search: { type: "string" } }),
  fn("open_email", "Read one whole email, by id from read_emails or by search words (sender or subject, e.g. \"linkedin\").", { id: { type: "number" }, search: { type: "string" } }),
  fn("add_event", "Add an event to the user's calendar. start/end are ISO 8601 with the user's UTC offset. remindMinutesBefore sets a spoken reminder.",
    { title: { type: "string" }, start: { type: "string" }, end: { type: "string" }, notes: { type: "string" }, remindMinutesBefore: { type: "number" } }, ["title", "start"]),
  fn("list_events", "List calendar events between two ISO times (defaults: now to 7 days ahead).", { from: { type: "string" }, to: { type: "string" } }),
  fn("delete_event", "Delete a calendar event by id.", { id: { type: "string" } }, ["id"]),
  fn("look", "Look through the user's camera and describe what you see. Only works while the camera is on.", { question: { type: "string" } }),
];

// ---------- web ----------
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36";
const decode = (s: string) =>
  s.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").trim();

// Bing's HTML results (DuckDuckGo blocks automated requests). Bing wraps links in
// /ck/a?...&u=a1<base64url> redirects, which are unwrapped here.
function unwrapBing(href: string) {
  const u = href.replace(/&amp;/g, "&").match(/[?&]u=a1([^&]+)/);
  if (!u) return href;
  try { return Buffer.from(u[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"); } catch { return href; }
}

async function bing(q: string) {
  const res = await fetch(`https://www.bing.com/search?q=${encodeURIComponent(q)}&setlang=en&mkt=en-IN`, { headers: { "User-Agent": UA, "Accept-Language": "en" }, signal: AbortSignal.timeout(12000) });
  const html = await res.text();
  const out: { title: string; url: string; snippet: string }[] = [];
  for (const [blk] of html.matchAll(/<li class="b_algo"[\s\S]*?<\/li>/g)) {
    const a = blk.match(/<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!a) continue;
    const p = blk.match(/<p[^>]*>([\s\S]*?)<\/p>/);
    out.push({ title: decode(a[2]), url: unwrapBing(a[1]), snippet: p ? decode(p[1]).replace(/Read more$/, "").slice(0, 240) : "" });
    if (out.length >= 4) break;
  }
  return out;
}

async function wikipedia(q: string) {
  const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=2&format=json&utf8=1`;
  const d = await (await fetch(url, { headers: { "User-Agent": "RubyAssistant/1.0" }, signal: AbortSignal.timeout(12000) })).json();
  return (d.query?.search || []).map((r: any) => ({
    title: `${r.title} (Wikipedia)`, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(r.title.replace(/ /g, "_"))}`, snippet: decode(r.snippet).slice(0, 240),
  }));
}

// Three free sources together: Bing (general), Google News (recent events), Wikipedia (facts).
async function webSearch(q: string): Promise<Out> {
  const [web, wiki, headlines] = await Promise.all([
    bing(q).catch(() => []),
    wikipedia(q).catch(() => []),
    news(q).then((r) => (Array.isArray(r.result) ? r.result.slice(0, 4) : [])).catch(() => []),
  ]);
  const result = { news: headlines, wikipedia: wiki, web };
  const found = web.length + wiki.length + headlines.length;
  return { result: found ? result : { error: "no results" }, verified: found > 0 };
}

async function readPage(url: string): Promise<Out> {
  if (!/^https?:\/\//i.test(url)) return { result: { error: "only http(s) links" }, verified: false };
  const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(15000) });
  const html = await res.text();
  const text = decode(
    html.replace(/<(script|style|noscript|svg|nav|footer|header)[\s\S]*?<\/\1>/gi, " ").replace(/<\/(p|div|h\d|li|br)>/gi, "\n"),
  ).replace(/\n\s*\n+/g, "\n").replace(/[ \t]+/g, " ");
  return { result: { url, text: text.slice(0, 3000) }, verified: res.ok };
}

async function news(topic?: string): Promise<Out> {
  const url = topic
    ? `https://news.google.com/rss/search?q=${encodeURIComponent(topic)}&hl=en&gl=IN&ceid=IN:en`
    : "https://news.google.com/rss?hl=en&gl=IN&ceid=IN:en";
  const xml = await (await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(15000) })).text();
  const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 6).map(([, it]) => ({
    title: decode((it.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || ""),
    source: decode((it.match(/<source[^>]*>([\s\S]*?)<\/source>/) || [])[1] || ""),
    published: (it.match(/<pubDate>([\s\S]*?)<\/pubDate>/) || [])[1] || "",
    link: (it.match(/<link>([\s\S]*?)<\/link>/) || [])[1] || "",
  }));
  return { result: items, verified: items.length > 0 };
}

// ---------- this PC ----------
// Opening only: explorer.exe opens a URL, file, folder or shortcut with its default
// handler. Nothing is run through a shell, so a name or URL can't inject commands.
export function launch(target: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (process.platform !== "win32") return resolve(false);
    const p = spawn("explorer.exe", [target], { detached: true, stdio: "ignore" });
    p.on("error", () => resolve(false));
    p.unref();
    setTimeout(() => resolve(true), 300);
  });
}

const HOME = os.homedir();
const KNOWN: Record<string, string> = {
  desktop: path.join(HOME, "Desktop"), documents: path.join(HOME, "Documents"), downloads: path.join(HOME, "Downloads"),
  pictures: path.join(HOME, "Pictures"), music: path.join(HOME, "Music"), videos: path.join(HOME, "Videos"),
};
const BUILTIN: Record<string, string> = {
  settings: "ms-settings:", calculator: "calculator:", calc: "calculator:", camera: "microsoft.windows.camera:",
  store: "ms-windows-store:", photos: "ms-photos:", mail: "outlookmail:", clock: "ms-clock:", "file explorer": KNOWN.downloads,
};

function startMenuShortcuts(): { name: string; file: string }[] {
  const roots = [
    path.join(process.env.ProgramData || "C:\\ProgramData", "Microsoft\\Windows\\Start Menu\\Programs"),
    path.join(process.env.APPDATA || "", "Microsoft\\Windows\\Start Menu\\Programs"),
    KNOWN.desktop, "C:\\Users\\Public\\Desktop",
  ];
  const out: { name: string; file: string }[] = [];
  const walk = (dir: string, depth: number) => {
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const f = path.join(dir, e.name);
      if (e.isDirectory() && depth < 3) walk(f, depth + 1);
      else if (/\.(lnk|url)$/i.test(e.name)) out.push({ name: e.name.replace(/\.(lnk|url)$/i, ""), file: f });
    }
  };
  roots.forEach((r) => walk(r, 0));
  return out;
}

async function openApp(name: string): Promise<Out> {
  const want = name.toLowerCase().trim();
  if (BUILTIN[want]) return { result: { opened: want }, verified: await launch(BUILTIN[want]) };
  const all = startMenuShortcuts();
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const w = norm(want);
  const hit = all.find((s) => norm(s.name) === w) || all.find((s) => norm(s.name).startsWith(w)) || all.find((s) => norm(s.name).includes(w));
  if (!hit) {
    if (want === "notepad" || want === "paint" || want === "mspaint") return { result: { opened: want }, verified: await launch(want === "notepad" ? "C:\\Windows\\notepad.exe" : "C:\\Windows\\System32\\mspaint.exe") };
    return { result: { error: `no app called "${name}" in the Start menu`, someInstalled: all.slice(0, 25).map((s) => s.name) }, verified: false };
  }
  return { result: { opened: hit.name }, verified: await launch(hit.file) };
}

async function openFile(p: string): Promise<Out> {
  const target = KNOWN[p.toLowerCase().trim()] || path.resolve(p.replace(/^~(?=$|[\\/])/, HOME));
  if (!fs.existsSync(target)) return { result: { error: `not found: ${target}` }, verified: false };
  if (/\.(exe|bat|cmd|ps1|vbs|msi|scr|com|js|jse|wsf)$/i.test(target)) return { result: { error: "Ruby doesn't run programs or scripts from files; use open_app" }, verified: false };
  return { result: { opened: target }, verified: await launch(target) };
}

function findFiles(name: string): Out {
  const want = name.toLowerCase();
  const hits: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (hits.length >= 15 || depth > 4) return;
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith(".") || e.name === "node_modules") continue;
      const f = path.join(dir, e.name);
      if (e.name.toLowerCase().includes(want)) hits.push(f);
      if (e.isDirectory()) walk(f, depth + 1);
    }
  };
  Object.values(KNOWN).forEach((d) => walk(d, 0));
  return { result: hits.length ? hits : { error: "nothing found" }, verified: hits.length > 0 };
}

// ---------- email (Gmail or any SMTP/IMAP account, set in .env.local) ----------
const mailCfg = () => ({
  user: process.env.EMAIL_USER,
  pass: process.env.EMAIL_APP_PASSWORD,
  smtp: process.env.EMAIL_SMTP_HOST || "smtp.gmail.com",
  imap: process.env.EMAIL_IMAP_HOST || "imap.gmail.com",
});
const noMail = { result: { error: "Email is not set up. Add EMAIL_USER and EMAIL_APP_PASSWORD to .env.local." }, verified: false };

async function sendEmail(i: Input): Promise<Out> {
  const c = mailCfg();
  if (!c.user || !c.pass) return noMail;
  const { docFile } = await import("./skills2");
  const files = (Array.isArray(i.attach) ? i.attach : []).map((n: unknown) => ({ asked: String(n), file: docFile(String(n)) }));
  const missing = files.filter((f: any) => !f.file).map((f: any) => f.asked);
  if (missing.length) return { result: { error: `no saved document matches ${missing.join(", ")}; ask the user to upload it with DOCUMENTS` }, verified: false };
  const draft = { from: c.user, to: String(i.to), subject: String(i.subject), body: String(i.body), attachments: files.map((f: any) => f.file.name) };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.to)) return { result: { error: "that is not a valid email address", draft }, verified: false };
  if (i.confirmed !== true) return { result: { needsConfirmation: true, draft, say: "Read the draft to the user and ask whether to send it." }, verified: false };
  const nodemailer = await import("nodemailer");
  const t = nodemailer.createTransport({ host: c.smtp, port: 465, secure: true, auth: { user: c.user, pass: c.pass } });
  const info = await t.sendMail({ from: c.user, to: draft.to, subject: draft.subject, text: draft.body, attachments: files.map((f: any) => ({ filename: f.file.name, path: f.file.path })) });
  return { result: { sent: true, to: draft.to, attachments: draft.attachments, messageId: info.messageId }, verified: (info.accepted || []).length > 0 };
}

// Listing the inbox is read-only (nothing gets marked as read); opening one
// email marks it read, as reading it in Gmail would. Each email comes with
// its id and the start of its text, so Ruby can summarise without a second step.
async function withInbox<T>(fnc: (client: any) => Promise<T>, readOnly = true): Promise<T> {
  const c = mailCfg();
  const { ImapFlow } = await import("imapflow");
  const client = new ImapFlow({ host: c.imap, port: 993, secure: true, auth: { user: c.user!, pass: c.pass! }, logger: false });
  let lock: { release(): void } | undefined;
  try {
    await client.connect();
    lock = await client.getMailboxLock("INBOX", { readOnly });
    return await fnc(client);
  } catch (error) {
    throw new Error(mailErrorMessage(error));
  } finally {
    lock?.release();
    if (client.usable) await client.logout().catch(() => client.close());
    else client.close();
  }
}

async function parseMail(source: Buffer, tz: string, max: number) {
  const { simpleParser } = await import("mailparser");
  const mail = await simpleParser(source);
  const text = (mail.text || String(mail.html || "").replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " "))
    .replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim();
  return {
    from: mail.from?.text ?? "", subject: mail.subject ?? "",
    time: mail.date?.toLocaleString("en-IN", { timeZone: tz, dateStyle: "medium", timeStyle: "short" }) ?? "",
    text: text.slice(0, max),
  };
}

async function readEmails(i: Input, ctx: Ctx): Promise<Out> {
  const c = mailCfg();
  if (!c.user || !c.pass) return noMail;
  const tz = ctx.tz || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const n = Math.min(10, Math.max(1, Number(i.count) || 5));
  return withInbox(async (client) => {
    const query = i.search ? { or: [{ from: String(i.search) }, { subject: String(i.search) }] } : {};
    const uids: number[] = (await client.search({ ...(i.unreadOnly ? { seen: false } : { all: true }), ...query }, { uid: true })) || [];
    const unreadTotal = i.unreadOnly && !i.search ? uids.length : undefined;
    const mails = [];
    if (uids.length) {
      for await (const m of client.fetch(uids.slice(-n), { source: true, flags: true }, { uid: true }))
        mails.push({ id: m.uid, unread: !m.flags?.has("\\Seen"), ...(await parseMail(m.source, tz, 400)) });
    }
    return { result: { ...(unreadTotal !== undefined ? { unreadTotal, showing: "the newest " + mails.length } : {}), emails: mails.reverse() }, verified: true };
  });
}

async function openEmail(i: Input, ctx: Ctx): Promise<Out> {
  const c = mailCfg();
  if (!c.user || !c.pass) return noMail;
  const tz = ctx.tz || Intl.DateTimeFormat().resolvedOptions().timeZone;
  return withInbox(async (client) => {
    let uid = Number(i.id) || 0;
    if (!uid && i.search) {
      const found: number[] = (await client.search({ or: [{ from: String(i.search) }, { subject: String(i.search) }] }, { uid: true })) || [];
      uid = found.at(-1) ?? 0;
    }
    if (!uid) return { result: { error: "no matching email; try read_emails with search" }, verified: false };
    const m = await client.fetchOne(String(uid), { source: true }, { uid: true });
    if (!m?.source) return { result: { error: "no email with that id" }, verified: false };
    await client.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true });
    return { result: { id: uid, ...(await parseMail(m.source, tz, 4000)) }, verified: true };
  }, false);
}

// ---------- calendar (Ruby's own, data/calendar.json) ----------
type Event = { id: string; title: string; start: string; end?: string; notes?: string; reminderTask?: string };

function addEvent(i: Input): Out {
  const start = new Date(i.start);
  if (isNaN(start.getTime())) return { result: { error: "start is not a valid time" }, verified: false };
  const ev: Event = { id: newId(), title: String(i.title), start: start.toISOString(), end: i.end ? new Date(i.end).toISOString() : undefined, notes: i.notes };
  if (i.remindMinutesBefore != null) {
    const t: Task = { id: newId(), prompt: `Remind the user: "${ev.title}" starts in ${i.remindMinutesBefore} minutes.`, runAt: new Date(start.getTime() - i.remindMinutesBefore * 60000).toISOString() };
    save("tasks", [...load<Task[]>("tasks", []), t]);
    ev.reminderTask = t.id;
  }
  save("calendar", [...load<Event[]>("calendar", []), ev]);
  return { result: ev, verified: load<Event[]>("calendar", []).some((e) => e.id === ev.id) };
}

function listEvents(i: Input, tz?: string): Out {
  const from = i.from ? new Date(i.from).getTime() : Date.now() - 3600000;
  const to = i.to ? new Date(i.to).getTime() : Date.now() + 7 * 86400000;
  const fmt = (iso?: string) => iso && new Date(iso).toLocaleString("en-GB", { timeZone: tz, weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" });
  const evs = load<Event[]>("calendar", []).filter((e) => { const t = new Date(e.start).getTime(); return t >= from && t <= to; })
    .sort((a, b) => a.start.localeCompare(b.start))
    .map((e) => ({ ...e, startLocal: fmt(e.start), endLocal: fmt(e.end) }));
  return { result: evs, verified: true };
}

function deleteEvent(id: string): Out {
  const ev = load<Event[]>("calendar", []).find((e) => e.id === id);
  save("calendar", load<Event[]>("calendar", []).filter((e) => e.id !== id));
  if (ev?.reminderTask) save("tasks", load<Task[]>("tasks", []).filter((t) => t.id !== ev.reminderTask));
  return { result: { id }, verified: !load<Event[]>("calendar", []).some((e) => e.id === id) };
}

// ---------- vision ----------
// Ask the vision model about an image (data: URL). Tries every Groq key.
export async function visionAsk(prompt: string, image: string): Promise<string | null> {
  for (const key of groqKeyList()) {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: process.env.GROQ_VISION_MODEL || "qwen/qwen3.8-27b",
        max_tokens: 500,
        messages: [{ role: "user", content: [{ type: "text", text: prompt }, { type: "image_url", image_url: { url: image } }] }],
      }),
      signal: AbortSignal.timeout(40000),
    }).catch(() => null);
    if (!res?.ok) continue;
    return (await res.json()).choices[0].message.content.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  }
  return null;
}

async function look(i: Input, ctx: Ctx): Promise<Out> {
  if (!ctx.image) return { result: { error: "The camera is off. Ask the user to press CAM." }, verified: false };
  const sees = await visionAsk(`${i.question || "Describe what you see."} This is a live webcam frame of the user. Be factual and brief; say if unsure.`, ctx.image);
  return sees ? { result: { sees }, verified: true } : { result: { error: "vision is unavailable right now" }, verified: false };
}

export async function runSkill(name: string, i: Input, ctx: Ctx): Promise<Out | null> {
  switch (name) {
    case "web_search": return webSearch(String(i.query));
    case "read_webpage": return readPage(String(i.url));
    case "news": return news(i.topic);
    case "open_website": {
      let u: URL;
      try { u = new URL(String(i.url)); } catch { return { result: { error: "not a valid link" }, verified: false }; }
      if (!/^https?:$/.test(u.protocol)) return { result: { error: "only http(s) links" }, verified: false };
      return { result: { opened: u.href }, verified: await launch(u.href) };
    }
    case "open_app": return openApp(String(i.name));
    case "open_file": return openFile(String(i.path));
    case "find_files": return findFiles(String(i.name));
    case "send_email": return sendEmail(i);
    case "read_emails": return readEmails(i, ctx);
    case "open_email": return openEmail(i, ctx);
    case "add_event": return addEvent(i);
    case "list_events": return listEvents(i, ctx.tz);
    case "delete_event": return deleteEvent(String(i.id));
    case "look": return look(i, ctx);
    default: return null;
  }
}
