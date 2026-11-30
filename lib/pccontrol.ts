// PC control: Ruby reads a window's buttons, boxes and links by name (Windows UI
// Automation, scripts/uia.ps1) and clicks, types, presses keys or scrolls.
// Safety: never types into password boxes; refuses payment / banking windows;
// keys come from a fixed list; nothing runs inside a mission; with the owner
// check on, only works while the owner is at the PC (guard.ts).
import { spawn } from "child_process";
import path from "path";
import type { Ctx } from "./skills";

type Out = { result: unknown; verified: boolean };
type El = { id: number; type: string; name: string; x: number; y: number; password?: boolean };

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

export const pcTools = [
  fn("screen_elements", "See the buttons, text boxes, links and items of a window on the PC, each with an id, so you can click or type in it. window: part of its title (e.g. \"WhatsApp\", \"Notepad\", \"Chrome\"); default the window the user was last using. Call this first, and again after the screen changes.",
    { window: { type: "string" } }),
  fn("click_element", "Click elements from screen_elements: by name (best, e.g. \"Seven\", \"Send\") or id. names clicks several in order (e.g. [\"Seven\",\"Plus\",\"Five\",\"Equals\"]). double for a double-click.",
    { name: { type: "string" }, names: { type: "array", items: { type: "string" } }, id: { type: "number" }, double: { type: "boolean" } }),
  fn("type_text", "Type text, into the element with this id (clicked first) or wherever the cursor is.", { text: { type: "string" }, id: { type: "number" } }, ["text"]),
  fn("press_keys", "Press keys, e.g. \"enter\", \"tab\", \"esc\", \"ctrl+s\", \"ctrl+a\", \"ctrl+c\", \"ctrl+v\", \"ctrl+z\", \"ctrl+f\", \"ctrl+t\", \"ctrl+w\", \"alt+tab\", \"backspace\", \"delete\", arrows, \"pageup\", \"pagedown\", \"home\", \"end\", \"f5\".", { keys: { type: "string" } }, ["keys"]),
  fn("scroll_screen", "Scroll the window up or down.", { direction: { type: "string", enum: ["up", "down"] }, amount: { type: "number" } }, ["direction"]),
];

// windows Ruby will not touch: money and passwords stay with the user
const OFF_LIMITS = /bank|net ?banking|upi|paytm|phonepe|google pay|gpay|razorpay|checkout|payment|password|credential|1password|bitwarden|lastpass|keepass/i;

let last: { window: string; elements: El[] } | null = null;

function uia(q: object): Promise<any> {
  return new Promise((resolve) => {
    if (process.platform !== "win32") return resolve({ error: "Windows only" });
    const p = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Sta", "-ExecutionPolicy", "Bypass", "-File", path.join(process.cwd(), "scripts", "uia.ps1")], { windowsHide: true });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    const t = setTimeout(() => p.kill(), 25000);
    p.on("close", () => { clearTimeout(t); try { resolve(JSON.parse(out.trim().split("\n").pop() || "{}")); } catch { resolve({ error: "the PC did not answer" }); } });
    p.on("error", () => resolve({ error: "powershell failed to start" }));
    p.stdin.end(JSON.stringify(q), "utf8");
  });
}

const KEY: Record<string, string> = {
  enter: "{ENTER}", tab: "{TAB}", esc: "{ESC}", escape: "{ESC}", backspace: "{BACKSPACE}", delete: "{DELETE}", up: "{UP}", down: "{DOWN}", left: "{LEFT}", right: "{RIGHT}",
  pageup: "{PGUP}", pagedown: "{PGDN}", home: "{HOME}", end: "{END}", f5: "{F5}", space: " ",
};
const LETTER = /^[a-z0-9]$/;
const MOD: Record<string, string> = { ctrl: "^", control: "^", alt: "%", shift: "+" };
// only these combinations, so nothing like win+r or ctrl+alt+del
const COMBOS = new Set(["ctrl+s", "ctrl+a", "ctrl+c", "ctrl+v", "ctrl+x", "ctrl+z", "ctrl+y", "ctrl+f", "ctrl+t", "ctrl+w", "ctrl+n", "ctrl+enter", "ctrl+tab", "alt+tab", "shift+tab", "ctrl+l", "ctrl+r", "ctrl+b", "ctrl+i", "ctrl+u", "ctrl+home", "ctrl+end"]);

function toSendKeys(keys: string): string | null {
  const k = keys.toLowerCase().replace(/\s+/g, "");
  if (KEY[k]) return KEY[k];
  if (!COMBOS.has(k)) return null;
  const parts = k.split("+");
  const main = parts.pop()!;
  const body = KEY[main] ?? (LETTER.test(main) ? main : null);
  return body ? parts.map((m) => MOD[m]).join("") + body : null;
}

const pick = (id: unknown) => last?.elements.find((e) => e.id === Number(id));
// by name: exact first, then starts-with, then contains (Text items are not clickable targets)
const byName = (n: string) => {
  const want = n.trim().toLowerCase();
  const els = (last?.elements ?? []).filter((e) => e.type !== "Text");
  return els.find((e) => e.name.toLowerCase() === want) ?? els.find((e) => e.name.toLowerCase().startsWith(want)) ?? els.find((e) => e.name.toLowerCase().includes(want));
};

export async function runPc(name: string, i: Record<string, any>, _ctx: Ctx): Promise<Out | null> {
  switch (name) {
    case "screen_elements": {
      const r = await uia({ action: "list", window: i.window || undefined });
      if (r.error) return { result: { error: r.error }, verified: false };
      if (OFF_LIMITS.test(r.window)) return { result: { error: `"${r.window}" looks like a payment or password window. Ruby does not control those; the user should do it.` }, verified: false };
      last = { window: r.window, elements: r.elements ?? [] };
      return { result: { window: r.window, elements: last.elements.map((e) => `${e.id}. [${e.type}] ${e.name || "(no name)"}${e.password ? " (password box)" : ""}`) }, verified: true };
    }
    case "click_element": {
      if (!last) return { result: { error: "call screen_elements first" }, verified: false };
      const wanted: (El | undefined)[] = Array.isArray(i.names) && i.names.length ? i.names.map((n: unknown) => byName(String(n))) : [i.name ? byName(String(i.name)) : pick(i.id)];
      const missing = wanted.findIndex((e) => !e);
      if (missing >= 0) return { result: { error: `no element called "${(i.names ?? [i.name ?? i.id])[missing]}"; call screen_elements and use a name from it` }, verified: false };
      const done: string[] = [];
      for (const e of wanted as El[]) {
        const r = await uia({ action: "click", window: last.window, x: e.x, y: e.y, double: !!i.double });
        if (!r.clicked) return { result: { error: r.error ?? "click failed", clickedSoFar: done }, verified: false };
        done.push(e.name);
      }
      return { result: { clicked: done, note: "Call screen_elements to see the result before telling the user what happened." }, verified: true };
    }
    case "type_text": {
      const e = i.id ? pick(i.id) : undefined;
      if (i.id && !e) return { result: { error: "unknown id; call screen_elements again" }, verified: false };
      if (e?.password) return { result: { error: "that is a password box; Ruby never types passwords" }, verified: false };
      const r = await uia({ action: "type", window: last?.window, text: String(i.text), ...(e ? { x: e.x, y: e.y } : {}) });
      return { result: r.error ? { error: r.error } : { typed: r.typed }, verified: !!r.typed };
    }
    case "press_keys": {
      const send = toSendKeys(String(i.keys));
      if (!send) return { result: { error: `"${i.keys}" is not one of the allowed keys` }, verified: false };
      const r = await uia({ action: "keys", window: last?.window, send });
      return { result: r.error ? { error: r.error } : { pressed: i.keys }, verified: !!r.pressed };
    }
    case "scroll_screen": {
      const r = await uia({ action: "scroll", window: last?.window, direction: i.direction === "up" ? "up" : "down", amount: Math.min(15, Math.max(1, Number(i.amount) || 5)) });
      return { result: r.error ? { error: r.error } : { scrolled: i.direction }, verified: !!r.scrolled };
    }
    default: return null;
  }
}
