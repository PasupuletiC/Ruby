// Doing things with email: mark read, archive, delete, open in Gmail, reply.
// Archive and delete are moves (to All Mail / Trash), so they can be undone in
// Gmail; both need confirmed: true, and without it Ruby only says what matched.
import { launch, type Ctx } from "./skills";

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

export const mailTools = [
  fn("email_action", "Act on emails in the inbox: mark_read, mark_unread, archive, delete (to Trash) or open_in_gmail (opens it in the browser on the PC). Pick emails by ids (from read_emails), or by search (sender or subject words), optionally only unread or only older than some days. archive, delete and marking more than 50 need confirmed: true; first call without it to learn how many match, tell the user and ask.",
    {
      action: { type: "string", enum: ["mark_read", "mark_unread", "archive", "delete", "open_in_gmail"] },
      ids: { type: "array", items: { type: "number" } },
      search: { type: "string" },
      unreadOnly: { type: "boolean" },
      olderThanDays: { type: "number" },
      confirmed: { type: "boolean" },
    }, ["action"]),
  fn("reply_email", "Reply to an email (by id from read_emails). Without confirmed: true this only returns the draft; read it to the user and send only after a clear yes.",
    { id: { type: "number" }, body: { type: "string" }, confirmed: { type: "boolean" } }, ["id", "body"]),
];

const cfg = () => ({ user: process.env.EMAIL_USER, pass: process.env.EMAIL_APP_PASSWORD, imap: process.env.EMAIL_IMAP_HOST || "imap.gmail.com", smtp: process.env.EMAIL_SMTP_HOST || "smtp.gmail.com" });
const noMail = { result: { error: "Email is not set up. Add EMAIL_USER and EMAIL_APP_PASSWORD to .env.local." }, verified: false };

async function inbox<T>(work: (client: any) => Promise<T>): Promise<T> {
  const c = cfg();
  const { ImapFlow } = await import("imapflow");
  const client = new ImapFlow({ host: c.imap, port: 993, secure: true, auth: { user: c.user!, pass: c.pass! }, logger: false });
  await client.connect();
  const lock = await client.getMailboxLock("INBOX");
  try {
    return await work(client);
  } finally {
    lock.release();
    await client.logout();
  }
}

// Gmail names its folders per language; find them by their special-use flag.
async function folder(client: any, use: string, fallback: string) {
  const list = await client.list();
  return list.find((f: any) => f.specialUse === use)?.path ?? fallback;
}

async function pick(client: any, i: Input): Promise<number[]> {
  if (Array.isArray(i.ids) && i.ids.length) return i.ids.map(Number).filter(Boolean);
  if (!i.search && !i.olderThanDays && !i.unreadOnly) return [];
  const q: Record<string, unknown> = {};
  if (i.search) q.or = [{ from: String(i.search) }, { subject: String(i.search) }];
  if (i.unreadOnly) q.seen = false;
  if (i.olderThanDays) q.before = new Date(Date.now() - Number(i.olderThanDays) * 86400000);
  return (await client.search(q, { uid: true })) || [];
}

// "1,2,3,7" -> "1:3,7": thousands of emails fit in one short IMAP command
function ranges(uids: number[]) {
  const u = [...new Set(uids)].sort((a, b) => a - b), out: string[] = [];
  for (let k = 0; k < u.length; k++) {
    const start = u[k];
    while (k + 1 < u.length && u[k + 1] === u[k] + 1) k++;
    out.push(start === u[k] ? `${start}` : `${start}:${u[k]}`);
  }
  return out.join(",");
}

async function emailAction(i: Input): Promise<Out> {
  const c = cfg();
  if (!c.user || !c.pass) return noMail;
  const action = String(i.action);
  return inbox(async (client) => {
    const uids = await pick(client, i);
    if (!uids.length) return { result: { error: "no emails matched; give ids, or search words / unreadOnly / olderThanDays" }, verified: false };
    const set = ranges(uids);
    // a big batch can't be told apart again afterwards, so check with the user first
    if ((action === "mark_read" || action === "mark_unread") && uids.length > 50 && i.confirmed !== true)
      return { result: { matched: uids.length, needsConfirmation: true, say: `Tell the user ${uids.length} emails match and ask before marking them all.` }, verified: false };

    if (action === "open_in_gmail") {
      const m = await client.fetchOne(String(uids.at(-1)), { emailId: true }, { uid: true });
      if (!m?.emailId) return { result: { error: "could not find that email" }, verified: false };
      const url = `https://mail.google.com/mail/?authuser=${encodeURIComponent(c.user!)}#all/${BigInt(m.emailId).toString(16)}`;
      return { result: { opened: "in Gmail on the PC" }, verified: await launch(url) };
    }
    if (action === "mark_read" || action === "mark_unread") {
      if (action === "mark_read") await client.messageFlagsAdd(set, ["\\Seen"], { uid: true });
      else await client.messageFlagsRemove(set, ["\\Seen"], { uid: true });
      // verify: how many of them still have the wrong state
      const wrong = (await client.search({ uid: set, seen: action !== "mark_read" }, { uid: true })) || [];
      return { result: { [action === "mark_read" ? "markedRead" : "markedUnread"]: uids.length - wrong.length }, verified: wrong.length === 0 };
    }
    if (action === "archive" || action === "delete") {
      if (i.confirmed !== true)
        return { result: { matched: uids.length, needsConfirmation: true, say: `Tell the user ${uids.length} emails match and ask before you ${action} them.${action === "delete" ? " They go to Trash (kept 30 days)." : " Archived emails stay in All Mail."}` }, verified: false };
      const to = action === "archive" ? await folder(client, "\\All", "[Gmail]/All Mail") : await folder(client, "\\Trash", "[Gmail]/Trash");
      await client.messageMove(set, to, { uid: true });
      const left = (await client.search({ uid: set }, { uid: true })) || [];
      return { result: { [action === "archive" ? "archived" : "movedToTrash"]: uids.length - left.length }, verified: left.length === 0 };
    }
    return { result: { error: "unknown action" }, verified: false };
  });
}

async function replyEmail(i: Input): Promise<Out> {
  const c = cfg();
  if (!c.user || !c.pass) return noMail;
  const orig = await inbox(async (client) => {
    const m = await client.fetchOne(String(i.id), { envelope: true }, { uid: true });
    return m?.envelope;
  });
  if (!orig) return { result: { error: "no email with that id" }, verified: false };
  const to = orig.replyTo?.[0]?.address || orig.from?.[0]?.address;
  const subject = /^re:/i.test(orig.subject || "") ? orig.subject : `Re: ${orig.subject || ""}`;
  const draft = { to, subject, body: String(i.body) };
  if (!to) return { result: { error: "that email has no reply address" }, verified: false };
  if (i.confirmed !== true) return { result: { needsConfirmation: true, draft, say: "Read the reply to the user and ask whether to send it." }, verified: false };
  const nodemailer = await import("nodemailer");
  const t = nodemailer.createTransport({ host: c.smtp, port: 465, secure: true, auth: { user: c.user, pass: c.pass } });
  // threaded under the original in both mailboxes
  const info = await t.sendMail({ from: c.user, to, subject, text: draft.body, inReplyTo: orig.messageId, references: orig.messageId });
  return { result: { sent: true, to, subject }, verified: (info.accepted || []).length > 0 };
}

export async function runMail(name: string, i: Input, _ctx: Ctx): Promise<Out | null> {
  switch (name) {
    case "email_action": return emailAction(i);
    case "reply_email": return replyEmail(i);
    default: return null;
  }
}
