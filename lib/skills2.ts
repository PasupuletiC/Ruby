// More of Ruby's skills: weather, routes, media keys, screen reading,
// documents and the daily briefing.
import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { load, newId, type Task } from "./store";
import { visionAsk, runSkill, type Ctx } from "./skills";

type Out = { result: unknown; verified: boolean };
type Input = Record<string, any>;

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

export const skillTools2 = [
  fn("weather", "Current weather and 3-day forecast. place defaults to the user's home city.", { place: { type: "string" } }),
  fn("route", "Distance and driving time between two places, plus a Google Maps link (open it with open_website if asked).",
    { from: { type: "string" }, to: { type: "string" } }, ["to"]),
  fn("media", "Control music/video and volume on this PC.",
    { action: { type: "string", enum: ["play_pause", "next", "previous", "volume_up", "volume_down", "mute"] }, steps: { type: "number" } }, ["action"]),
  fn("read_screen", "Take a screenshot of the user's PC screen and describe it or answer a question about it.", { question: { type: "string" } }),
  fn("list_documents", "List documents the user has given Ruby.", {}),
  fn("search_documents", "Search inside the user's documents and return the most relevant passages.", { query: { type: "string" } }, ["query"]),
  fn("daily_briefing", "Everything for a morning briefing: weather, today's calendar, reminders due today and top news. Use when the user says good morning or asks for a briefing.", {}),
];

// ---------- places + weather ----------
const UA = { "User-Agent": "RubyAssistant/1.0 (personal assistant)" };

// Home location: RUBY_CITY if set, else guessed from the internet connection (cached).
let home: { name: string; lat: number; lon: number; cc: string } | null | undefined;
export async function homePlace() {
  if (home !== undefined) return home;
  if (process.env.RUBY_CITY) {
    home = await geocode(process.env.RUBY_CITY, "");
  } else {
    const d = await fetch("https://ipwho.is/", { headers: UA, signal: AbortSignal.timeout(8000) }).then((r) => r.json()).catch(() => null);
    home = d?.success ? { name: [d.city, d.region, d.country].filter(Boolean).join(", "), lat: d.latitude, lon: d.longitude, cc: d.country_code } : null;
  }
  return home;
}

// Places are looked up in the user's own country first, so "Hyderabad airport"
// means the one nearby, not the one in another country.
async function geocode(place: string, cc?: string): Promise<{ name: string; lat: number; lon: number; cc: string } | null> {
  const country = cc ?? (await homePlace())?.cc ?? "";
  const osm = async (bias: boolean) => {
    const q = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(place)}&format=json&limit=1&addressdetails=1${bias && country ? `&countrycodes=${country.toLowerCase()}` : ""}`;
    const n = await (await fetch(q, { headers: UA, signal: AbortSignal.timeout(10000) })).json().catch(() => []);
    return n[0] ? { name: n[0].display_name.split(",").slice(0, 3).join(",").trim(), lat: +n[0].lat, lon: +n[0].lon, cc: (n[0].address?.country_code || "").toUpperCase() } : null;
  };
  return (country ? await osm(true) : null) ?? (await osm(false)) ?? (await (async () => {
    const d = await (await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(place)}&count=1&language=en${country ? `&countryCode=${country}` : ""}`, { signal: AbortSignal.timeout(10000) })).json().catch(() => ({}));
    const r = d.results?.[0];
    return r ? { name: [r.name, r.admin1, r.country].filter(Boolean).join(", "), lat: r.latitude, lon: r.longitude, cc: r.country_code || "" } : null;
  })());
}

const WMO: Record<number, string> = {
  0: "clear sky", 1: "mainly clear", 2: "partly cloudy", 3: "overcast", 45: "fog", 48: "fog", 51: "light drizzle", 53: "drizzle", 55: "heavy drizzle",
  61: "light rain", 63: "rain", 65: "heavy rain", 71: "light snow", 73: "snow", 75: "heavy snow", 80: "rain showers", 81: "rain showers",
  82: "violent rain showers", 95: "thunderstorm", 96: "thunderstorm with hail", 99: "thunderstorm with hail",
};

async function weather(place?: string): Promise<Out> {
  const p = place ? await geocode(place) : await homePlace();
  if (!p) return { result: { error: `couldn't find ${place || "your location"}; set RUBY_CITY in .env.local` }, verified: false };
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${p.lat}&longitude=${p.lon}&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=3`;
  const d = await (await fetch(url, { signal: AbortSignal.timeout(10000) })).json();
  return {
    result: {
      place: p.name,
      now: { tempC: d.current.temperature_2m, feelsLikeC: d.current.apparent_temperature, humidity: d.current.relative_humidity_2m, windKmh: d.current.wind_speed_10m, sky: WMO[d.current.weather_code] ?? "unknown" },
      days: d.daily.time.map((t: string, i: number) => ({
        date: t, sky: WMO[d.daily.weather_code[i]] ?? "", maxC: d.daily.temperature_2m_max[i], minC: d.daily.temperature_2m_min[i], rainChance: d.daily.precipitation_probability_max[i],
      })),
    },
    verified: true,
  };
}

async function route(from: string | undefined, to: string): Promise<Out> {
  const [a, b] = await Promise.all([from ? geocode(from) : homePlace(), geocode(to)]);
  if (!a || !b) return { result: { error: `couldn't find ${!a ? from || "your location" : to}` }, verified: false };
  const d = await (await fetch(`https://router.project-osrm.org/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?overview=false`, { headers: UA, signal: AbortSignal.timeout(12000) })).json();
  const r = d.routes?.[0];
  const maps = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(a.name)}&destination=${encodeURIComponent(b.name)}`;
  if (!r) return { result: { from: a.name, to: b.name, error: "no driving route", maps }, verified: false };
  return { result: { from: a.name, to: b.name, distanceKm: Math.round(r.distance / 100) / 10, drivingMinutes: Math.round(r.duration / 60), note: "time is without live traffic", maps }, verified: true };
}

// ---------- PC: media keys + screenshot (fixed PowerShell scripts, no user text inside) ----------
function powershell(script: string, timeout = 15000): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    if (process.platform !== "win32") return resolve({ ok: false, out: "Windows only" });
    const p = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], { windowsHide: true });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    const t = setTimeout(() => p.kill(), timeout);
    p.on("close", (code) => { clearTimeout(t); resolve({ ok: code === 0, out: out.trim() }); });
    p.on("error", () => resolve({ ok: false, out: "powershell failed to start" }));
  });
}

const KEYS: Record<string, number> = { play_pause: 0xb3, next: 0xb0, previous: 0xb1, volume_up: 0xaf, volume_down: 0xae, mute: 0xad };

async function media(action: string, steps?: number): Promise<Out> {
  const vk = KEYS[action];
  if (!vk) return { result: { error: "unknown action" }, verified: false };
  const n = action.startsWith("volume_") && action !== "mute" ? Math.max(1, Math.min(25, Math.round(Number(steps) || 5))) : 1;
  const script = `$s=Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);' -Name K -Namespace W -PassThru; for($i=0;$i -lt ${n};$i++){ $s::keybd_event(${vk},0,1,[UIntPtr]::Zero); $s::keybd_event(${vk},0,3,[UIntPtr]::Zero); Start-Sleep -Milliseconds 30 }`;
  const r = await powershell(script);
  return { result: { done: action, presses: n }, verified: r.ok };
}

async function readScreen(question?: string): Promise<Out> {
  const file = path.join(os.tmpdir(), `ruby-screen-${newId()}.jpg`);
  const script = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); $w=[Math]::Min(1600,$b.Width); $h=[int]($b.Height*$w/$b.Width); $small=New-Object System.Drawing.Bitmap $bmp,$w,$h; $small.Save('${file.replace(/'/g, "''")}',[System.Drawing.Imaging.ImageFormat]::Jpeg); $g.Dispose(); $bmp.Dispose(); $small.Dispose()`;
  const r = await powershell(script, 20000);
  if (!r.ok || !fs.existsSync(file)) return { result: { error: "couldn't take a screenshot", detail: r.out.slice(0, 200) }, verified: false };
  const image = `data:image/jpeg;base64,${fs.readFileSync(file).toString("base64")}`;
  fs.unlinkSync(file);
  const answer = await visionAsk(`${question || "Describe what is on this screen and what the user seems to be doing."} This is a screenshot of the user's PC. Be concise; read out important text.`, image);
  return answer ? { result: { screen: answer }, verified: true } : { result: { error: "vision is unavailable right now" }, verified: false };
}

// ---------- documents (data/docs/<id>.json) ----------
const DOCS = path.join(process.cwd(), "data", "docs");
type Doc = { id: string; name: string; added: string; chunks: string[]; file?: string };

export async function addDocument(name: string, bytes: Buffer): Promise<{ id: string; name: string; chunks: number }> {
  let text = "";
  if (/\.pdf$/i.test(name)) {
    const { extractText, getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    text = (await extractText(pdf, { mergePages: true })).text as string;
  } else if (/\.docx$/i.test(name)) {
    const mammoth = await import("mammoth");
    text = (await mammoth.extractRawText({ buffer: bytes })).value;
  } else {
    text = bytes.toString("utf8");
  }
  text = text.replace(/\r/g, "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  if (!text) throw new Error("no readable text in that file");
  // ~900-character chunks on paragraph boundaries
  const chunks: string[] = [];
  let cur = "";
  for (const para of text.split(/\n\n+/)) {
    if ((cur + "\n\n" + para).length > 900 && cur) { chunks.push(cur); cur = ""; }
    cur = cur ? cur + "\n\n" + para : para;
    while (cur.length > 1400) { chunks.push(cur.slice(0, 900)); cur = cur.slice(900); }
  }
  if (cur) chunks.push(cur);
  fs.mkdirSync(DOCS, { recursive: true });
  const doc: Doc = { id: newId(), name, added: new Date().toISOString(), chunks };
  // keep the original too, so it can be attached to an email (a resume, say)
  const ext = (/\.[a-z0-9]+$/i.exec(name)?.[0] ?? ".bin").toLowerCase();
  doc.file = `${doc.id}${ext}`;
  fs.writeFileSync(path.join(DOCS, doc.file), bytes);
  fs.writeFileSync(path.join(DOCS, `${doc.id}.json`), JSON.stringify(doc));
  return { id: doc.id, name, chunks: chunks.length };
}

// The saved original of a document, found by (part of) its name; newest first.
export function docFile(name: string): { name: string; path: string } | null {
  const want = name.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const d = allDocs()
    .filter((x) => x.file && fs.existsSync(path.join(DOCS, x.file)))
    .sort((a, b) => b.added.localeCompare(a.added))
    .find((x) => x.name.toLowerCase().replace(/[^a-z0-9]+/g, "").includes(want) || (/resume|cv/.test(want) && /resume|cv|engineer/i.test(x.name)));
  return d ? { name: d.name, path: path.join(DOCS, d.file!) } : null;
}

export function allDocs(): Doc[] {
  try {
    return fs.readdirSync(DOCS).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(DOCS, f), "utf8")));
  } catch {
    return [];
  }
}

function searchDocs(query: string): Out {
  const words = query.toLowerCase().split(/\W+/).filter((w) => w.length > 2);
  const hits: { doc: string; score: number; text: string }[] = [];
  for (const d of allDocs())
    d.chunks.forEach((c) => {
      const lc = c.toLowerCase();
      const score = words.reduce((s, w) => s + (lc.split(w).length - 1), 0);
      if (score) hits.push({ doc: d.name, score, text: c });
    });
  hits.sort((a, b) => b.score - a.score);
  return { result: hits.length ? hits.slice(0, 4).map(({ doc, text }) => ({ doc, text })) : { error: "nothing matching in the documents" }, verified: hits.length > 0 };
}

// ---------- daily briefing ----------
async function briefing(ctx: Ctx): Promise<Out> {
  const tz = ctx.tz || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const dayEnd = new Date(Date.now() + 24 * 3600000).toISOString();
  const [w, events, headlines] = await Promise.all([
    weather().catch(() => null),
    runSkill("list_events", { from: new Date().toISOString(), to: dayEnd }, ctx).catch(() => null),
    runSkill("news", {}, ctx).catch(() => null),
  ]);
  const tasks = load<Task[]>("tasks", []).filter((t) => !t.done && new Date(t.runAt).getTime() < Date.now() + 24 * 3600000)
    .map((t) => ({ what: t.prompt, at: new Date(t.runAt).toLocaleString("en-GB", { timeZone: tz, hour: "numeric", minute: "2-digit", weekday: "short" }) }));
  return {
    result: {
      today: new Date().toLocaleDateString("en-GB", { timeZone: tz, weekday: "long", day: "numeric", month: "long" }),
      weather: w?.result ?? "unavailable",
      calendar: events?.result ?? [],
      reminders: tasks,
      news: Array.isArray(headlines?.result) ? (headlines!.result as any[]).slice(0, 4).map((n) => n.title) : [],
    },
    verified: true,
  };
}

export async function runSkill2(name: string, i: Input, ctx: Ctx): Promise<Out | null> {
  switch (name) {
    case "weather": return weather(i.place || undefined);
    case "route": return route(i.from || undefined, String(i.to));
    case "media": return media(String(i.action), i.steps);
    case "read_screen": return readScreen(i.question || undefined);
    case "list_documents": return { result: allDocs().map((d) => ({ name: d.name, added: d.added, parts: d.chunks.length })), verified: true };
    case "search_documents": return searchDocs(String(i.query));
    case "daily_briefing": return briefing(ctx);
    default: return null;
  }
}
