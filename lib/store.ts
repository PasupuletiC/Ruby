// Ruby's persistent state: long-term memory, scheduled tasks and an action log.
// Plain JSON files under data/ so you can read and edit them by hand.
import fs from "fs";
import path from "path";

const DIR = path.join(process.cwd(), "data");

function file(name: string) {
  fs.mkdirSync(DIR, { recursive: true });
  return path.join(DIR, `${name}.json`);
}

export function load<T>(name: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file(name), "utf8")) as T;
  } catch {
    return fallback;
  }
}

export function save<T>(name: string, value: T) {
  const f = file(name);
  fs.writeFileSync(f + ".tmp", JSON.stringify(value, null, 2));
  fs.renameSync(f + ".tmp", f);
}

export type Memory = { id: string; text: string; tags: string[]; at: string };
export type Task = {
  id: string;
  prompt: string;
  runAt: string; // ISO time of the next run
  everyMinutes?: number; // repeat interval; absent = one-off
  lastResult?: string;
  lastRunAt?: string;
  done?: boolean;
  alarm?: string; // a timer/alarm: rings with this label instead of asking the brain
  alert?: boolean; // a proactive notice Ruby raised herself (already done when created)
};
export type ActionLog = { at: string; tool: string; input: unknown; result: string; verified: boolean };

export const newId = () => Math.random().toString(36).slice(2, 10);

export function logAction(entry: ActionLog) {
  const log = load<ActionLog[]>("actions", []);
  log.push(entry);
  save("actions", log.slice(-500));
}

// Every Groq key in the environment: GROQ_API_KEY, then GROQ_API_KEY_2, _3, … in number order (any count).
export function groqKeyList(): string[] {
  const extra = Object.keys(process.env)
    .map((k) => k.match(/^GROQ_API_KEY_(\d+)$/))
    .filter((m): m is RegExpMatchArray => !!m)
    .sort((a, b) => Number(a[1]) - Number(b[1]))
    .map((m) => process.env[m[0]]!.trim());
  return [process.env.GROQ_API_KEY?.trim(), ...extra].filter((k): k is string => !!k);
}
