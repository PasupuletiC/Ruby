// Watches the inbox and pops Ruby's little robot up on the PC when an email
// arrives (scripts/popup.ps1), and also tells the page / Telegram.
// RUBY_EMAIL_ALERTS: "primary" (default: Gmail's Primary tab only, skipping
// promotions and social), "all", or "off".
import { spawn } from "child_process";
import path from "path";
import { notify } from "./alerts";
import { instantMatches } from "./jobs";
import { mailErrorMessage } from "./mail-error";

// LinkedIn activity worth a pop-up, read from LinkedIn's notification emails
// (LinkedIn does not let personal apps read the feed itself). Newsletters,
// Premium offers and "X is hiring" are skipped; job alerts go to the job tracker.
// RUBY_LINKEDIN_ALERTS=off turns these off.
const LINKEDIN_RULES: [RegExp, string][] = [
  [/messaged you|sent you a message|new message|inmail/i, "✉️ MESSAGE"],
  [/commented on|replied to your comment/i, "💬 COMMENT"],
  [/mentioned you|tagged you/i, "@ MENTION"],
  [/reacted to|reactions? (to|on) your|likes? your/i, "👍 REACTION"],
  [/accepted your invitation|wants to connect|invited you to connect|invitation to connect/i, "🤝 CONNECTION"],
  [/application (was )?(sent|viewed)|viewed your application|application status|complete your application/i, "📨 APPLICATION"],
  [/profile views?|viewed your profile|appeared in .*search/i, "👀 PROFILE"],
];
const linkedinKind = (from: string, subject: string) =>
  /@(?:[a-z-]+\.)?linkedin\.com$/i.test(from) && !/jobalerts-noreply|newsletters-noreply/i.test(from) ? LINKEDIN_RULES.find(([re]) => re.test(subject))?.[1] : undefined;

const JOB_SENDERS = ["jobalerts-noreply@linkedin.com", "indeed.com", "glassdoor.com", "naukri.com"];

let lastUid = 0;
let busy = false;

export function popup(card: { title: string; from: string; subject: string; preview: string; url?: string }) {
  if (process.platform !== "win32") return;
  const p = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Sta", "-ExecutionPolicy", "Bypass", "-File",
    path.join(process.cwd(), "scripts", "popup.ps1"), "-robot", path.join(process.cwd(), "public", "robot.png")], { windowsHide: true });
  p.on("error", () => {});
  p.stdin.end(JSON.stringify(card), "utf8");
}

async function check() {
  const user = process.env.EMAIL_USER, pass = process.env.EMAIL_APP_PASSWORD;
  const mode = (process.env.RUBY_EMAIL_ALERTS || "primary").toLowerCase();
  if (!user || !pass || mode === "off" || busy) return;
  busy = true;
  try {
    const { ImapFlow } = await import("imapflow");
    const { simpleParser } = await import("mailparser");
    const client = new ImapFlow({ host: process.env.EMAIL_IMAP_HOST || "imap.gmail.com", port: 993, secure: true, auth: { user, pass }, logger: false });
    await client.connect();
    const lock = await client.getMailboxLock("INBOX", { readOnly: true });
    try {
      // first run: start from the newest email, so old mail never pops up
      if (!lastUid) { lastUid = Math.max(0, (client.mailbox && typeof client.mailbox === "object" ? client.mailbox.uidNext : 1) - 1); return; }
      const query: Record<string, unknown> = { uid: `${lastUid + 1}:*`, seen: false };
      if (mode === "primary" && /gmail/i.test(process.env.EMAIL_IMAP_HOST || "imap.gmail.com")) query.gmraw = "category:primary";
      // job alerts (they usually land in Updates, not Primary) are checked for matching jobs
      const jobUids: number[] = ((await client.search({ uid: `${lastUid + 1}:*`, or: JOB_SENDERS.map((f) => ({ from: f })) }, { uid: true })) || []).filter((u: number) => u > lastUid);
      // LinkedIn's own notification emails (any tab), apart from job alerts
      const liUids: number[] = process.env.RUBY_LINKEDIN_ALERTS === "off" ? [] :
        ((await client.search({ uid: `${lastUid + 1}:*`, from: "linkedin.com" }, { uid: true })) || []).filter((u: number) => u > lastUid && !jobUids.includes(u));
      const uids = ((await client.search(query, { uid: true })) || []).filter((u: number) => u > lastUid && !jobUids.includes(u) && !liUids.includes(u));
      const top = (client.mailbox && typeof client.mailbox === "object" ? client.mailbox.uidNext : 1) - 1;
      if (top > lastUid) lastUid = top;
      if (jobUids.length) await jobAlerts(client, jobUids.slice(-10), simpleParser);
      if (liUids.length) await linkedinAlerts(client, liUids.slice(-10), user);
      if (!uids.length) return;
      // a burst (back online after a while): one summary card instead of many
      if (uids.length > 3) {
        popup({ title: "RUBY · NEW EMAIL", from: `${uids.length} new emails`, subject: "Ask me to read them to you.", preview: "" });
        notify(`You have ${uids.length} new emails.`);
        return;
      }
      for await (const m of client.fetch(uids.join(","), { source: true, emailId: true }, { uid: true })) {
        if (!m.source) continue;
        const mail = await simpleParser(m.source);
        const from = mail.from?.value?.[0]?.name || mail.from?.value?.[0]?.address || "Someone";
        const text = (mail.text || String(mail.html || "").replace(/<[^>]+>/g, " ")).replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim();
        const url = m.emailId ? `https://mail.google.com/mail/?authuser=${encodeURIComponent(user)}#all/${BigInt(m.emailId).toString(16)}` : undefined;
        popup({ title: "RUBY · NEW EMAIL", from, subject: mail.subject || "(no subject)", preview: text.slice(0, 120), url });
        notify(`New email from ${from}: ${mail.subject || "(no subject)"}${url ? ` ${url}` : ""}`);
      }
    } finally {
      lock.release();
      await client.logout();
    }
  } catch (e) {
    console.error(`[ruby] email watch: ${mailErrorMessage(e)}`);
  } finally {
    busy = false;
  }
}

async function linkedinAlerts(client: any, uids: number[], user: string) {
  const hits: { kind: string; subject: string; url?: string }[] = [];
  for await (const m of client.fetch(uids.join(","), { envelope: true, emailId: true }, { uid: true })) {
    const subject = m.envelope?.subject || "";
    const kind = linkedinKind(m.envelope?.from?.[0]?.address || "", subject);
    if (kind) hits.push({ kind, subject, url: m.emailId ? `https://mail.google.com/mail/?authuser=${encodeURIComponent(user)}#all/${BigInt(m.emailId).toString(16)}` : undefined });
  }
  if (hits.length > 3) {
    popup({ title: "RUBY · LINKEDIN", from: `${hits.length} LinkedIn updates`, subject: hits.slice(0, 2).map((h) => h.subject).join(" · "), preview: "Ask me: what's new on LinkedIn?" });
    notify(`${hits.length} LinkedIn updates, like: ${hits[0].subject}`);
    return;
  }
  for (const h of hits) {
    popup({ title: `RUBY · LINKEDIN · ${h.kind}`, from: h.subject, subject: "", preview: "Click to open it.", url: h.url });
    notify(`LinkedIn: ${h.subject}${h.url ? ` ${h.url}` : ""}`);
  }
}

// Each matching job pops up on its own (at most 3; more become one summary card).
async function jobAlerts(client: any, uids: number[], simpleParser: (s: Buffer) => Promise<any>) {
  const hits = [];
  for await (const m of client.fetch(uids.join(","), { source: true }, { uid: true })) {
    if (!m.source) continue;
    const mail = await simpleParser(m.source);
    hits.push(...instantMatches(mail.from?.value?.[0]?.address || "", String(mail.html || ""), mail.text || "", mail.subject || ""));
  }
  if (!hits.length) return;
  if (hits.length > 3) {
    popup({ title: "RUBY · JOB MATCH", from: `${hits.length} new jobs for you`, subject: hits.slice(0, 3).map((j) => j.title).join(" · "), preview: "Ask me: show my new job matches." });
    notify(`${hits.length} new jobs match you:\n${hits.slice(0, 8).map((j) => `• ${j.title}${j.company ? ` at ${j.company}` : ""}${j.place ? `, ${j.place}` : ""} ${j.link}`).join("\n")}`);
    return;
  }
  for (const j of hits) {
    popup({ title: `RUBY · JOB MATCH · ${j.source.toUpperCase()}`, from: j.title, subject: [j.company, j.place].filter(Boolean).join(" · "), preview: j.salary || "Click to open the job.", url: j.link });
    notify(`New job match: ${j.title}${j.company ? ` at ${j.company}` : ""}${j.place ? `, ${j.place}` : ""}. ${j.link}`);
  }
}

export function startMailWatch() {
  const g = globalThis as { __rubyMailWatch?: boolean };
  if (g.__rubyMailWatch) return;
  g.__rubyMailWatch = true;
  check();
  setInterval(check, 60000);
}
