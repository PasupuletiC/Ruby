// Ruby's skills, part 4: timers and alarms, routines, WhatsApp, notes and YouTube.
import { load, save, newId, type Task } from "./store";
import { launch, type Ctx } from "./skills";
import { addDocument } from "./skills2";

type Out = { result: unknown; verified: boolean };
type Input = Record<string, any>;
type Routine = { name: string; steps: string[] };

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

export const skillTools4 = [
  fn("set_timer", "Set a timer or alarm that rings with sound on the PC and in Ruby's page. Give minutes (and/or seconds) for a timer, or at (ISO time with the user's offset) for an alarm. everyMinutes 1440 makes a daily alarm.",
    { label: { type: "string" }, minutes: { type: "number" }, seconds: { type: "number" }, at: { type: "string" }, everyMinutes: { type: "number" } }, ["label"]),
  fn("save_routine", "Save a routine: a name the user can say (e.g. \"study mode\") and the steps to do, each a plain instruction like \"open notion\" or \"set a 50 minute focus timer\".",
    { name: { type: "string" }, steps: { type: "array", items: { type: "string" } } }, ["name", "steps"]),
  fn("run_routine", "Get the steps of a saved routine. Then do every step with your tools, in order.", { name: { type: "string" } }, ["name"]),
  fn("list_routines", "List saved routines.", {}),
  fn("delete_routine", "Delete a saved routine.", { name: { type: "string" } }, ["name"]),
  fn("whatsapp_message", "Open WhatsApp with a message ready for the user to send. phone is digits with country code (e.g. 919876543210); look it up with recall first. Without confirmed: true this only returns the draft; read it to the user and ask before opening.",
    { text: { type: "string" }, phone: { type: "string" }, confirmed: { type: "boolean" } }, ["text"]),
  fn("save_note", "Save a note, summary or piece of writing to the user's documents so they can ask about it later.", { title: { type: "string" }, text: { type: "string" } }, ["title", "text"]),
  fn("youtube_transcript", "Get the title, description and (when available) the transcript of a YouTube video, to summarise it.", { url: { type: "string" } }, ["url"]),
];

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, "").trim();

function setTimer(i: Input): Out {
  const ms = (Number(i.minutes) || 0) * 60000 + (Number(i.seconds) || 0) * 1000;
  const when = i.at ? new Date(i.at) : new Date(Date.now() + ms);
  if (isNaN(when.getTime()) || (!i.at && ms <= 0)) return { result: { error: "give minutes, seconds or at" }, verified: false };
  const label = String(i.label || "Timer");
  const t: Task = { id: newId(), prompt: `Alarm: ${label}`, runAt: when.toISOString(), alarm: label, everyMinutes: i.everyMinutes || undefined };
  save("tasks", [...load<Task[]>("tasks", []), t]);
  return { result: { id: t.id, label, ringsAt: t.runAt }, verified: load<Task[]>("tasks", []).some((x) => x.id === t.id) };
}

function routines(i: Input, name: string): Out {
  const all = load<Routine[]>("routines", []);
  const key = norm(String(i.name ?? ""));
  if (name === "list_routines") return { result: all, verified: true };
  if (name === "save_routine") {
    const steps = (i.steps ?? []).map(String).filter(Boolean);
    if (!key || !steps.length) return { result: { error: "a name and at least one step are needed" }, verified: false };
    save("routines", [...all.filter((r) => norm(r.name) !== key), { name: String(i.name), steps }]);
    return { result: { saved: i.name, steps }, verified: load<Routine[]>("routines", []).some((r) => norm(r.name) === key) };
  }
  if (name === "delete_routine") {
    save("routines", all.filter((r) => norm(r.name) !== key));
    return { result: { deleted: i.name }, verified: !load<Routine[]>("routines", []).some((r) => norm(r.name) === key) };
  }
  const r = all.find((x) => norm(x.name) === key) ?? all.find((x) => norm(x.name).includes(key) || key.includes(norm(x.name)));
  return r ? { result: { routine: r.name, doTheseStepsNow: r.steps }, verified: true } : { result: { error: "no routine with that name", routines: all.map((x) => x.name) }, verified: false };
}

async function whatsapp(i: Input): Promise<Out> {
  const phone = String(i.phone ?? "").replace(/\D/g, "");
  const text = String(i.text);
  if (!i.confirmed) return { result: { draft: { to: phone || "(the user picks the chat)", text }, note: "Read this to the user and ask before sending." }, verified: false };
  const url = `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
  const ok = await launch(url);
  return { result: { opened: "WhatsApp with the message ready; the user presses send" }, verified: ok };
}

async function saveNote(i: Input): Promise<Out> {
  const name = `${String(i.title).replace(/[\\/:*?"<>|]/g, "").slice(0, 80) || "note"}.txt`;
  const d = await addDocument(name, Buffer.from(String(i.text), "utf8"));
  return { result: { saved: d.name, parts: d.chunks }, verified: d.chunks > 0 };
}

const decode = (s: string) => s.replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">");

async function youtube(url: string): Promise<Out> {
  const id = /(?:v=|youtu\.be\/|shorts\/|embed\/)([\w-]{11})/.exec(url)?.[1];
  if (!id) return { result: { error: "not a YouTube video link" }, verified: false };
  const html = await fetch(`https://www.youtube.com/watch?v=${id}&hl=en`, { headers: { "User-Agent": "Mozilla/5.0", "Accept-Language": "en" }, signal: AbortSignal.timeout(15000) }).then((r) => r.text());
  const title = decode(/<meta name="title" content="([^"]*)"/.exec(html)?.[1] ?? "");
  const desc = JSON.parse(`"${/"shortDescription":"((?:[^"\\]|\\.)*)"/.exec(html)?.[1] ?? ""}"`);
  let transcript = "";
  const tracks = /"captionTracks":(\[.*?\])/.exec(html)?.[1];
  if (tracks) {
    try {
      const list = JSON.parse(tracks) as { baseUrl: string; languageCode: string }[];
      const pick = list.find((t) => t.languageCode.startsWith("en")) ?? list[0];
      const xml = await fetch(pick.baseUrl, { signal: AbortSignal.timeout(15000) }).then((r) => r.text());
      transcript = decode(xml.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    } catch {}
  }
  return { result: { title, description: desc.slice(0, 1500), transcript: transcript.slice(0, 6000) || "(no transcript available; summarise from the title and description)" }, verified: !!title };
}

export async function runSkill4(name: string, i: Input, _ctx: Ctx): Promise<Out | null> {
  switch (name) {
    case "set_timer": return setTimer(i);
    case "save_routine": case "run_routine": case "list_routines": case "delete_routine": return routines(i, name);
    case "whatsapp_message": return whatsapp(i);
    case "save_note": return saveNote(i);
    case "youtube_transcript": return youtube(String(i.url));
    default: return null;
  }
}
