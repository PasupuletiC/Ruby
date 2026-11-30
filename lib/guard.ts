// Safety rules applied to every tool call before it runs.
//  - Missions (background work) never send, post, delete or touch the PC: those
//    tools are turned into drafts or refused, and the user approves later.
//  - Owner check: once the owner's face is enrolled, requests typed or spoken on
//    the PC itself may only do sensitive things (send, post, delete, control the
//    PC or phone) while the camera has seen the owner in the last 2 minutes, or
//    after verify_owner with the PIN. The phone (PIN-protected) and the owner's
//    Telegram chat already prove who it is.
import fs from "fs";
import path from "path";

export type Channel = "pc" | "phone" | "telegram" | "scheduler";

const g = globalThis as { __rubyPresence?: { ownerSeen: number; unlockedUntil: number } };
const presence = () => (g.__rubyPresence ??= { ownerSeen: 0, unlockedUntil: 0 });
export const ownerSeen = () => { presence().ownerSeen = Date.now(); };
export const lastOwnerSeen = () => presence().ownerSeen;
export const unlockOwner = (minutes = 5) => { presence().unlockedUntil = Date.now() + minutes * 60000; };

// The owner can also prove it is them by telling Ruby the PIN (RUBY_PIN).
export const ownerTools = [
  {
    type: "function" as const,
    function: {
      name: "verify_owner",
      description: "The user tells you their PIN to unlock sensitive actions (sending, posting, deleting, PC/phone control) for 5 minutes when the camera can't confirm them.",
      parameters: { type: "object", required: ["pin"], properties: { pin: { type: "string" } } },
    },
  },
];
export function verifyOwner(pin: string) {
  const real = (process.env.RUBY_PIN || "").trim();
  const ok = real.length >= 6 && String(pin).replace(/\D/g, "") === real;
  if (ok) unlockOwner(5);
  return { result: ok ? { unlocked: "for 5 minutes" } : { error: "wrong PIN" }, verified: ok };
}

export function faceEnrolled() {
  try {
    return (JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "face.json"), "utf8")).descriptors ?? []).length > 0;
  } catch {
    return false;
  }
}

// tools that act only once the user has said yes (confirmed: true)
const CONFIRMED = new Set(["send_email", "reply_email", "linkedin_post", "whatsapp_message", "phone_sms", "phone_call"]);
// tools that act on the PC or phone directly
const DIRECT = new Set(["click_element", "type_text", "press_keys", "scroll_screen", "lock_pc", "phone_ring", "phone_send", "phone_message"]);

const isSensitive = (name: string, i: Record<string, any>) =>
  DIRECT.has(name) ||
  (CONFIRMED.has(name) && i.confirmed === true) ||
  (name === "email_action" && ["archive", "delete"].includes(i.action) && i.confirmed === true) ||
  (name === "approve_mission_drafts");

export function guard(name: string, i: Record<string, any>, ctx: { mission?: string; channel?: Channel }): { input: Record<string, any> } | { refuse: string } {
  if (ctx.mission) {
    if (DIRECT.has(name) || name === "approve_mission_drafts" || name === "start_mission") return { refuse: "Not allowed inside a background mission. Note it in your report for the user instead." };
    if (CONFIRMED.has(name) || name === "email_action") return { input: { ...i, confirmed: false } }; // drafts only
  }
  if (ctx.channel === "pc" && faceEnrolled() && isSensitive(name, i)) {
    const p = presence();
    if (Date.now() - p.ownerSeen > 2 * 60000 && Date.now() > p.unlockedUntil)
      return { refuse: "Owner check: I can only do this when the camera sees the owner (turn on PRESENCE), or after they tell you their PIN (verify_owner). Ask them." };
  }
  return { input: i };
}
