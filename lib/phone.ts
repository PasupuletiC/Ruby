// The user's Android phone, through KDE Connect (free; install it on the PC and
// the phone and pair them once). Ruby can ring the phone, send SMS from it,
// start a call (opens the dialer with the number; the user taps call), send a
// link or file to it, and pop a message on its screen. Arguments go straight to
// kdeconnect-cli (no shell), so text can't run as a command.
import { spawn } from "child_process";
import fs from "fs";
import type { Ctx } from "./skills";

type Out = { result: unknown; verified: boolean };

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

export const phoneTools = [
  fn("phone_status", "Is the user's phone connected (KDE Connect)?", {}),
  fn("phone_ring", "Ring the user's phone loudly so they can find it.", {}),
  fn("phone_sms", "Send an SMS from the user's phone. number with country code. Without confirmed: true this only returns the draft; read it and ask first.",
    { number: { type: "string" }, text: { type: "string" }, confirmed: { type: "boolean" } }, ["number", "text"]),
  fn("phone_call", "Start a phone call: opens the phone's dialer with the number (the user taps call). Ask first; confirmed: true to do it.",
    { number: { type: "string" }, confirmed: { type: "boolean" } }, ["number"]),
  fn("phone_send", "Send a link or a file on this PC to the user's phone.", { item: { type: "string" } }, ["item"]),
  fn("phone_message", "Show a short message on the phone's screen.", { text: { type: "string" } }, ["text"]),
];

const CLI = ["C:\\Program Files\\KDE Connect\\bin\\kdeconnect-cli.exe", "C:\\Program Files (x86)\\KDE Connect\\bin\\kdeconnect-cli.exe"].find((p) => fs.existsSync(p));
const SETUP = "KDE Connect is not set up. On the PC run: winget install KDE.KDEConnect (or get it from the Microsoft Store). On the phone install KDE Connect from the Play Store, open both on the same Wi-Fi (or USB tethering) and pair them.";

function cli(args: string[]): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    if (!CLI) return resolve({ ok: false, out: SETUP });
    const p = spawn(CLI, args, { windowsHide: true });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    const t = setTimeout(() => p.kill(), 15000);
    p.on("close", (code) => { clearTimeout(t); resolve({ ok: code === 0, out: out.trim() }); });
    p.on("error", () => resolve({ ok: false, out: "kdeconnect-cli failed to start" }));
  });
}

// the first paired, reachable phone
async function device(): Promise<{ id: string; name: string } | null> {
  const r = await cli(["-a", "--id-name-only"]);
  const line = r.ok ? r.out.split(/\r?\n/).find((l) => l.trim()) : undefined;
  if (!line) return null;
  const [id, ...name] = line.trim().split(" ");
  return { id, name: name.join(" ") };
}

const digits = (n: string) => String(n).replace(/[^\d+]/g, "");

export async function runPhone(name: string, i: Record<string, any>, _ctx: Ctx): Promise<Out | null> {
  if (!name.startsWith("phone_")) return null;
  if (!CLI) return { result: { error: SETUP }, verified: false };
  const d = await device();
  if (name === "phone_status") return { result: d ? { connected: d.name } : { connected: false, help: "Open KDE Connect on the phone, same network as the PC, and pair it." }, verified: !!d };
  if (!d) return { result: { error: "The phone isn't connected. Open KDE Connect on it (same Wi-Fi or USB tethering) and make sure it's paired." }, verified: false };
  switch (name) {
    case "phone_ring": { const r = await cli(["-d", d.id, "--ring"]); return { result: r.ok ? { ringing: d.name } : { error: r.out }, verified: r.ok }; }
    case "phone_message": { const r = await cli(["-d", d.id, "--ping-msg", String(i.text).slice(0, 300)]); return { result: r.ok ? { shown: true } : { error: r.out }, verified: r.ok }; }
    case "phone_send": {
      const item = String(i.item);
      const okItem = /^https?:\/\//.test(item) || fs.existsSync(item);
      if (!okItem) return { result: { error: "give a web link or a file path on this PC" }, verified: false };
      const r = await cli(["-d", d.id, "--share", item]);
      return { result: r.ok ? { sent: item } : { error: r.out }, verified: r.ok };
    }
    case "phone_sms": {
      const number = digits(i.number);
      if (number.replace("+", "").length < 6) return { result: { error: "that doesn't look like a phone number" }, verified: false };
      if (i.confirmed !== true) return { result: { needsConfirmation: true, draft: { to: number, text: i.text }, say: "Read the SMS to the user and ask before sending." }, verified: false };
      const r = await cli(["-d", d.id, "--send-sms", String(i.text), "--destination", number]);
      return { result: r.ok ? { sent: true, to: number } : { error: r.out }, verified: r.ok };
    }
    case "phone_call": {
      const number = digits(i.number);
      if (number.replace("+", "").length < 3) return { result: { error: "that doesn't look like a phone number" }, verified: false };
      if (i.confirmed !== true) return { result: { needsConfirmation: true, call: number, say: "Ask the user before calling." }, verified: false };
      const r = await cli(["-d", d.id, "--share", `tel:${number}`]);
      return { result: r.ok ? { dialing: number, note: "The phone's dialer is open; the user taps call." } : { error: r.out }, verified: r.ok };
    }
  }
  return null;
}
