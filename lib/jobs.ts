// Job tracker: reads the job-alert emails from LinkedIn, Indeed, Glassdoor and
// Naukri, pulls out each job (title, company, place, salary, link), drops
// duplicates across sites, and ranks them against the user's preferences.
// Kept in data/jobs.json; the inbox is only read (nothing marked as read).
import { load, save, newId, type Task } from "./store";
import type { Ctx } from "./skills";
import { allDocs, docFile } from "./skills2";
import fs from "fs";
import path from "path";

type Out = { result: unknown; verified: boolean };
type Input = Record<string, any>;
export type Job = { key: string; title: string; company: string; place: string; salary?: string; link: string; source: string; seen: string; told?: boolean };
type Prefs = { keywords: string[]; locations: string[]; exclude: string[]; instant?: boolean };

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

export const jobTools = [
  fn("job_digest", "The best NEW jobs from the user's LinkedIn, Indeed, Glassdoor and Naukri alert emails, ranked by their preferences. Each job is only reported once.",
    { days: { type: "number" }, count: { type: "number" } }),
  fn("jobs_for_resume", "Match the user's resume against the jobs from their alert emails. Returns the resume text and a numbered list of real jobs: pick the best 5 to 8 ONLY from that list (never invent a job or take one from the resume), give title, company and place exactly as listed plus its link, say briefly why each fits, prefer the saved locations, and offer to save matching job preferences. document: part of the resume's file name (default: the newest document that looks like a resume or CV).",
    { document: { type: "string" }, days: { type: "number" } }),
  fn("application_kit", "Everything to write a job application email: the user's own template letter, their resume text, the job's details if known, and the resume file. Write the letter by copying the template exactly (every paragraph, the project links block and the sign-off), changing only: the role and company, the interested-in-contributing line to fit this job, and the relocation line (use the job's city, or say you are happy to work remotely if it is remote). Then call send_email with confirmed=false and attach [resume] to make the draft, read it to the user including the attachment, and send only after a yes. job: the role and company, plus anything known about it.",
    { job: { type: "string" } }, ["job"]),
  fn("job_search", "Search every job collected so far (title, company or place words), e.g. \"remote ML\".", { query: { type: "string" } }, ["query"]),
  fn("set_job_preferences", "Save what jobs the user wants: keywords (roles/skills), locations (cities, \"remote\"), exclude (words to skip, e.g. \"senior\", \"sales\"). dailyTime (HH:MM, 24h) sends a daily job digest; dailyTime \"off\" stops it. instant: true pops up each matching job on the PC (and phone) as soon as its alert email arrives, all day; false stops that.",
    { keywords: { type: "array", items: { type: "string" } }, locations: { type: "array", items: { type: "string" } }, exclude: { type: "array", items: { type: "string" } }, dailyTime: { type: "string" }, instant: { type: "boolean" } }),
];

const clean = (s: string) => s.replace(/[­͏​-‏⁠﻿]/g, "").replace(/[ \t]+/g, " ").trim();
const lines = (text: string) => clean(text).replace(/\[?https?:\/\/\S+\]?/g, "").split(/\n/).map(clean).filter(Boolean);
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const anchors = (html: string) =>
  [...html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)].map((m) => ({ href: m[1].replace(/&amp;/g, "&"), text: clean(m[2].replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ")) }));
// the line after the job's title in the plain-text version of the email
const after = (ls: string[], title: string, n = 1) => { const i = ls.findIndex((l) => l === title); return i >= 0 ? ls[i + n] ?? "" : ""; };

function linkedin(html: string, text: string): Omit<Job, "seen" | "key">[] {
  const ls = lines(text), out = [];
  for (const a of anchors(html)) {
    const id = /\/jobs\/view\/(\d+)/.exec(a.href)?.[1];
    if (!id || !a.text || a.text.length > 120) continue;
    out.push({ title: a.text, company: after(ls, a.text, 1), place: after(ls, a.text, 2), link: `https://www.linkedin.com/jobs/view/${id}/`, source: "LinkedIn" });
  }
  return out;
}

function indeed(html: string, text: string): Omit<Job, "seen" | "key">[] {
  const ls = lines(text), out = [];
  for (const a of anchors(html)) {
    const jk = /[?&]jk=([a-f0-9]+)/.exec(a.href)?.[1];
    if (!jk || !a.text || a.text.length > 120) continue;
    const [company, place] = after(ls, a.text).split(/\s+-\s+/);
    const pay = after(ls, a.text, 2);
    out.push({ title: a.text, company: company ?? "", place: place ?? "", salary: /₹|\$|a year|a month/.test(pay) ? pay : undefined, link: `https://in.indeed.com/viewjob?jk=${jk}`, source: "Indeed" });
  }
  return out;
}

// Glassdoor's links are scrambled, so its jobs are read from the text:
// company (with rating), title, place, salary, "Easy Apply", age.
function glassdoor(text: string): Omit<Job, "seen" | "key">[] {
  const out = [];
  let block: string[] = [];
  for (const l of lines(text)) {
    if (/^(\d+[dh]|\d+\+?d|Just posted|Today)$/i.test(l)) {
      const salary = block.find((x) => /₹|\$/.test(x));
      const b = block.filter((x) => x !== salary && !/^(avatar|easy apply)$/i.test(x));
      if (b.length >= 3) {
        const [company, title, place] = b.slice(-3);
        out.push({
          title, company: company.replace(/\s*\d\.\d\s*★\s*$/, ""), place, salary,
          link: `https://www.glassdoor.co.in/Job/jobs.htm?sc.keyword=${encodeURIComponent(`${title} ${company.replace(/\s*\d\.\d\s*★\s*$/, "")}`)}`, source: "Glassdoor",
        });
      }
      block = [];
    } else block.push(l);
  }
  return out;
}

function naukri(html: string): Omit<Job, "seen" | "key">[] {
  return anchors(html)
    .filter((a) => /naukri\.com\/job-listings-/.test(a.href) && a.text && a.text.length < 120)
    .map((a) => ({ title: a.text, company: "", place: "", link: a.href.split("?")[0], source: "Naukri" }));
}

const SOURCES = [
  { from: "jobalerts-noreply@linkedin.com", parse: (h: string, t: string) => linkedin(h, t) },
  { from: "indeed.com", parse: (h: string, t: string) => indeed(h, t) },
  { from: "glassdoor.com", parse: (_h: string, t: string, subject: string) => (/job/i.test(subject) ? glassdoor(t) : []) },
  { from: "naukri.com", parse: (h: string) => naukri(h) },
];

let lastScan = 0;
async function scan(days: number) {
  const user = process.env.EMAIL_USER, pass = process.env.EMAIL_APP_PASSWORD;
  if (!user || !pass) throw new Error("Email is not set up. Add EMAIL_USER and EMAIL_APP_PASSWORD to .env.local.");
  const { ImapFlow } = await import("imapflow");
  const { simpleParser } = await import("mailparser");
  const client = new ImapFlow({ host: process.env.EMAIL_IMAP_HOST || "imap.gmail.com", port: 993, secure: true, auth: { user, pass }, logger: false });
  await client.connect();
  const lock = await client.getMailboxLock("INBOX", { readOnly: true });
  const all = load<Job[]>("jobs", []);
  const known = new Set(all.map((j) => j.key));
  let added = 0;
  try {
    const since = new Date(Date.now() - days * 86400000);
    for (const s of SOURCES) {
      const uids: number[] = ((await client.search({ from: s.from, since }, { uid: true })) || []).slice(-25);
      if (!uids.length) continue;
      for await (const m of client.fetch(uids.join(","), { source: true }, { uid: true })) {
        if (!m.source) continue;
        const mail = await simpleParser(m.source);
        for (const j of s.parse(String(mail.html || ""), mail.text || "", mail.subject || "")) {
          if (!j.title) continue;
          // the same job posted on several sites counts once
          const key = `${norm(j.title)}|${norm(j.company)}`;
          if (known.has(key)) continue;
          known.add(key);
          all.push({ ...j, key, seen: (mail.date ?? new Date()).toISOString() });
          added++;
        }
      }
    }
  } finally {
    lock.release();
    await client.logout();
  }
  save("jobs", all.slice(-3000));
  lastScan = Date.now();
  return added;
}

function score(j: Job, p: Prefs) {
  const t = norm(j.title), where = norm(`${j.place} ${j.title}`), all = norm(`${j.title} ${j.company} ${j.place}`);
  if (p.exclude.some((w) => all.includes(norm(w)))) return -1;
  let s = 0;
  for (const k of p.keywords) if (t.includes(norm(k))) s += 3;
  for (const l of p.locations) if (where.includes(norm(l))) s += 2;
  if (j.salary) s += 0.5;
  return s;
}

// A job somewhere the user did not ask for (e.g. "New York, NY" when they want
// India or remote) is not worth a pop-up. Unknown or remote places pass.
const ABROAD = /united states|\busa?\b|, ?[A-Z]{2}$|united kingdom|\buk\b|canada|australia|germany|singapore|dubai|\buae\b|europe|new york|california|texas|alaska|london|toronto/i;
function placeOk(j: Job, p: Prefs) {
  if (!p.locations.length || !j.place || /remote/i.test(j.place)) return true;
  if (p.locations.some((l) => norm(j.place).includes(norm(l)))) return true;
  return !ABROAD.test(j.place);
}

// Called by the inbox watcher for each newly arrived email: if it is a job alert
// and instant alerts are on, store its jobs and return the ones worth telling now.
export function instantMatches(fromAddress: string, html: string, text: string, subject: string): Job[] {
  const p = load<Prefs>("jobprefs", { keywords: [], locations: [], exclude: [] });
  const src = SOURCES.find((s) => fromAddress.toLowerCase().includes(s.from));
  if (!src || !p.instant || !p.keywords.length) return [];
  const all = load<Job[]>("jobs", []);
  const known = new Set(all.map((j) => j.key));
  const hits: Job[] = [];
  for (const j of src.parse(html, text, subject)) {
    const key = `${norm(j.title)}|${norm(j.company)}`;
    if (!j.title || known.has(key)) continue;
    known.add(key);
    const job: Job = { ...j, key, seen: new Date().toISOString() };
    if (score(job, p) >= 3 && placeOk(job, p)) { job.told = true; hits.push(job); }
    all.push(job);
  }
  save("jobs", all.slice(-3000));
  return hits;
}

const brief = (j: Job) => ({ title: j.title, company: j.company, place: j.place, salary: j.salary, source: j.source, link: j.link });

async function digest(i: Input): Promise<Out> {
  const days = Math.min(14, Math.max(1, Number(i.days) || 2));
  const added = Date.now() - lastScan > 5 * 60000 || i.days ? await scan(days) : 0;
  const p = load<Prefs>("jobprefs", { keywords: [], locations: [], exclude: [] });
  const all = load<Job[]>("jobs", []);
  const fresh = all.filter((j) => !j.told).map((j) => ({ j, s: score(j, p) })).filter((x) => x.s >= 0 && (!p.keywords.length || x.s >= 3));
  fresh.sort((a, b) => b.s - a.s || b.j.seen.localeCompare(a.j.seen));
  const pick = fresh.slice(0, Math.min(15, Math.max(1, Number(i.count) || 8))).map((x) => x.j);
  const keys = new Set(pick.map((j) => j.key));
  save("jobs", all.map((j) => (keys.has(j.key) ? { ...j, told: true } : j)));
  return {
    result: {
      newJobsFound: added, matchingNotYetTold: fresh.length, jobs: pick.map(brief),
      ...(p.keywords.length ? {} : { note: "No job preferences saved yet; ask the user which roles and places they want (set_job_preferences)." }),
    },
    verified: true,
  };
}

async function forResume(i: Input): Promise<Out> {
  const docs = allDocs().sort((a, b) => b.added.localeCompare(a.added));
  const want = norm(String(i.document ?? ""));
  const doc = (want && docs.find((d) => norm(d.name).includes(want))) || docs.find((d) => /resume|cv|curriculum/i.test(d.name)) || docs[0];
  if (!doc) return { result: { error: "no resume found; ask the user to upload it with the DOCUMENTS button" }, verified: false };
  const days = Math.min(14, Math.max(1, Number(i.days) || 3));
  if (Date.now() - lastScan > 5 * 60000 || i.days) await scan(days);
  const cutoff = Date.now() - days * 86400000;
  // newest first, at most 25, as one short line each
  const jobs = load<Job[]>("jobs", []).filter((j) => new Date(j.seen).getTime() >= cutoff).slice(-25).reverse();
  return {
    result: {
      preferredLocations: load<Prefs>("jobprefs", { keywords: [], locations: [], exclude: [] }).locations,
      resume: { name: doc.name, text: doc.chunks.join("\n\n").slice(0, 2200) },
      jobs: jobs.map((j, n) => `${n + 1}. ${j.title} | ${j.company} | ${j.place}${j.salary ? ` | ${j.salary}` : ""} | ${j.source} | ${j.link}`),
    },
    verified: jobs.length > 0,
  };
}

function kit(i: Input): Out {
  let template = "";
  try { template = fs.readFileSync(path.join(process.cwd(), "data", "apply-template.txt"), "utf8"); } catch {}
  const resume = docFile("resume");
  const doc = allDocs().sort((a, b) => b.added.localeCompare(a.added)).find((d) => /resume|cv|engineer/i.test(d.name));
  // the job itself, if it came from the user's alerts: its city decides the relocation line
  const words = norm(String(i.job)).split(" ").filter((w) => w.length > 2);
  const known = load<Job[]>("jobs", []).map((j) => ({ j, s: words.filter((w) => norm(`${j.title} ${j.company}`).includes(w)).length })).sort((a, b) => b.s - a.s)[0];
  const jobInfo = known && known.s >= 2 ? brief(known.j) : undefined;
  return {
    result: {
      job: i.job, ...(jobInfo ? { jobDetails: jobInfo } : {}),
      template: template || "(no template saved: write a short, formal application)",
      resumeText: doc ? doc.chunks.join("\n\n").slice(0, 1800) : "(no resume uploaded)",
      attach: resume ? [resume.name] : [],
      note: resume ? "Pass attach: [\"resume\"] to send_email. If the company's email address is not known, ask the user for it." : "No resume file is saved to attach; ask the user to upload it with DOCUMENTS.",
    },
    verified: !!template && !!resume,
  };
}

function search(q: string): Out {
  const words = norm(q).split(" ").filter(Boolean);
  const hits = load<Job[]>("jobs", []).filter((j) => { const t = norm(`${j.title} ${j.company} ${j.place} ${j.source}`); return words.every((w) => t.includes(w)); });
  return { result: { total: hits.length, jobs: hits.slice(-12).reverse().map(brief) }, verified: true };
}

function setPrefs(i: Input): Out {
  const list = (v: unknown) => (Array.isArray(v) ? v.map(String).map((s) => s.trim()).filter(Boolean) : undefined);
  const old = load<Prefs>("jobprefs", { keywords: [], locations: [], exclude: [] });
  const p: Prefs = {
    keywords: list(i.keywords) ?? old.keywords, locations: list(i.locations) ?? old.locations, exclude: list(i.exclude) ?? old.exclude,
    instant: typeof i.instant === "boolean" ? i.instant : old.instant,
  };
  if (p.instant && !p.keywords.length) return { result: { error: "instant alerts need keywords first (which roles?), or every job would pop up" }, verified: false };
  save("jobprefs", p);
  let daily: string | undefined;
  const hm = /^(\d{1,2}):(\d{2})$/.exec(String(i.dailyTime ?? ""));
  if (/^(off|none|stop|no)$/i.test(String(i.dailyTime ?? "").trim())) {
    save("tasks", load<Task[]>("tasks", []).filter((t) => !t.prompt.startsWith("[job digest]")));
    daily = "stopped";
  } else if (hm) {
    const at = new Date();
    at.setHours(Number(hm[1]), Number(hm[2]), 0, 0);
    if (at.getTime() <= Date.now()) at.setDate(at.getDate() + 1);
    const tasks = load<Task[]>("tasks", []).filter((t) => !t.prompt.startsWith("[job digest]"));
    save("tasks", [...tasks, { id: newId(), prompt: "[job digest] Call job_digest and tell the user the best new jobs in a few short sentences (title, company, place).", runAt: at.toISOString(), everyMinutes: 1440 }]);
    daily = at.toISOString();
  }
  const digestOn = load<Task[]>("tasks", []).some((t) => t.prompt.startsWith("[job digest]") && !t.done);
  return {
    result: { saved: p, dailyDigest: daily === "stopped" ? "stopped" : digestOn ? `on${daily ? ` from ${daily}` : ""}` : "off", instantAlerts: !!p.instant },
    // re-read both: the preferences file, and the digest really being on or off as asked
    verified: JSON.stringify(load<Prefs>("jobprefs", old)) === JSON.stringify(p) && (daily !== "stopped" || !digestOn),
  };
}

export async function runJobs(name: string, i: Input, _ctx: Ctx): Promise<Out | null> {
  switch (name) {
    case "job_digest": return digest(i);
    case "job_search": return search(String(i.query));
    case "jobs_for_resume": return forResume(i);
    case "application_kit": return kit(i);
    case "set_job_preferences": return setPrefs(i);
    default: return null;
  }
}
