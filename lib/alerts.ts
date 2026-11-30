// Ruby speaks up on her own: an event about to start, rain on the way, a disk
// nearly full. Notices are stored as finished tasks, so the page shows and
// speaks them like reminders, and they also go to Telegram.
import { spawn } from "child_process";
import { load, save, newId, type Task } from "./store";
import { homePlace } from "./skills2";

type Event = { id: string; title: string; start: string; reminderTask?: string };

export function notify(text: string) {
  const now = new Date().toISOString();
  save("tasks", [...load<Task[]>("tasks", []).slice(-200), { id: newId(), prompt: "(alert)", runAt: now, lastRunAt: now, lastResult: text, done: true, alert: true }]);
  import("./telegram").then((t) => t.telegramSend(`🔔 ${text}`)).catch(() => {});
}

// Each notice is sent once: its key is remembered in data/alerts.json.
function once(key: string, text: string) {
  const sent = load<string[]>("alerts", []);
  if (sent.includes(key)) return;
  save("alerts", [...sent.slice(-300), key]);
  notify(text);
}

const clock = (d: Date) => d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });

function events() {
  const now = Date.now();
  for (const e of load<Event[]>("calendar", [])) {
    const t = new Date(e.start).getTime();
    // events that already have their own reminder are left to it
    if (!e.reminderTask && t > now && t - now <= 15 * 60000) once(`event:${e.id}`, `${e.title} starts at ${clock(new Date(t))}.`);
  }
}

async function rain() {
  const home = await homePlace();
  if (!home) return;
  const d = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${home.lat}&longitude=${home.lon}&hourly=precipitation_probability&forecast_hours=3&timezone=auto`, { signal: AbortSignal.timeout(10000) }).then((r) => r.json()).catch(() => null);
  const probs: number[] = d?.hourly?.precipitation_probability ?? [];
  const i = probs.findIndex((p) => p >= 70);
  if (i < 0) return;
  const day = new Date().toISOString().slice(0, 10);
  once(`rain:${day}:${Math.floor(new Date().getHours() / 6)}`, `Heads up: rain is likely ${i === 0 ? "within the hour" : `in about ${i} hours`} (${probs[i]}% chance). Take an umbrella if you're going out.`);
}

function disk() {
  if (process.platform !== "win32") return;
  const p = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "$d=Get-PSDrive C; [math]::Round($d.Free/1GB,1), [math]::Round(($d.Used+$d.Free)/1GB,1) -join ' '"], { windowsHide: true });
  let out = "";
  p.stdout.on("data", (x) => (out += x));
  p.on("close", () => {
    const [free, size] = out.trim().split(/\s+/).map(Number);
    if (size && free / size < 0.1) once(`disk:${new Date().toISOString().slice(0, 10)}`, `Your C drive is almost full: only ${free} GB free. Want me to find big files you could delete?`);
  });
}

// Rings on the PC itself, so an alarm is heard even with Ruby's page closed.
export function ringPc() {
  if (process.platform !== "win32") return;
  spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "$p=New-Object Media.SoundPlayer 'C:\Windows\Media\Alarm01.wav'; 1..3 | % { $p.PlaySync() }"], { windowsHide: true, detached: true, stdio: "ignore" }).unref();
}

let last = { rain: 0, disk: 0 };
export async function checkAlerts() {
  events();
  const now = Date.now();
  if (now - last.rain > 30 * 60000) { last.rain = now; await rain().catch(() => {}); }
  if (now - last.disk > 6 * 3600000) { last.disk = now; disk(); }
}
