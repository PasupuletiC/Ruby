// Runs due tasks every 10 seconds while the server is up.
import { load, save, type Task } from "./store";
import { think } from "./brain";
import { checkAlerts, ringPc, notify } from "./alerts";
import { stepMissions } from "./missions";

let running = false;

async function tick() {
  if (running) return;
  running = true;
  try {
    const now = Date.now();
    for (const t of load<Task[]>("tasks", [])) {
      if (t.done || new Date(t.runAt).getTime() > now) continue;
      let result: string;
      if (t.alarm) {
        // timers and alarms ring straight away; no need to ask the brain
        result = `⏰ ${t.alarm}`;
        ringPc();
      } else try {
        result = (await think([{ role: "user", content: `[Scheduled task - you set this earlier; do it now and reply with only the result to tell the user. Do not schedule anything.]
${t.prompt}` }], { channel: "scheduler" })).reply;
      } catch (e) {
        result = `Failed: ${(e as Error).message}`;
      }
      // Re-read so edits made while Claude was thinking are kept.
      const tasks = load<Task[]>("tasks", []);
      const cur = tasks.find((x) => x.id === t.id);
      if (!cur) continue;
      cur.lastResult = result;
      // Also deliver it to Telegram when Ruby is connected there.
      import("./telegram").then((t) => t.telegramSend(result.startsWith("⏰") ? result : `⏰ ${result}`)).catch(() => {});
      cur.lastRunAt = new Date().toISOString();
      if (cur.everyMinutes) cur.runAt = new Date(Date.now() + cur.everyMinutes * 60000).toISOString();
      else cur.done = true;
      save("tasks", tasks);
    }
    await checkAlerts().catch(() => {});
    await stepMissions(think, notify).catch(() => {});
  } finally {
    running = false;
  }
}

export function startScheduler() {
  const g = globalThis as { __rubyScheduler?: boolean };
  if (g.__rubyScheduler) return;
  g.__rubyScheduler = true;
  setInterval(tick, 10000);
}
