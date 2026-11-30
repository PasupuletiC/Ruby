// Ruby knows what is in the user's files: PDFs, Word, text, Markdown and CSV in
// Documents, Downloads and Desktop are read in the background (new or changed
// files only, every 6 hours) into data/fileindex.json, and searched by meaning-
// ish keyword ranking. Code folders, app data and secrets-looking files are skipped.
import fs from "fs";
import os from "os";
import path from "path";
import { load, save } from "./store";
import type { Ctx } from "./skills";

type Out = { result: unknown; verified: boolean };
type Entry = { path: string; name: string; mtime: number; chunks: string[] };

export const fileTools = [
  {
    type: "function" as const,
    function: {
      name: "search_my_files",
      description: "Search inside the user's own files (PDF, Word, text, CSV in Documents, Downloads and Desktop) by what they contain, e.g. \"offer letter salary\", \"internship certificate\". Returns matching passages with the file path (open it with open_file).",
      parameters: { type: "object", required: ["query"], properties: { query: { type: "string" } } },
    },
  },
];

const HOME = os.homedir();
const ROOTS = ["Documents", "Downloads", "Desktop", "OneDrive\\Documents", "OneDrive\\Desktop"].map((d) => path.join(HOME, d));
const EXT = /\.(pdf|docx|txt|md|csv)$/i;
const SKIP_DIR = /^(node_modules|\.git|\.next|dist|build|\.venv|venv|__pycache__|AppData|\.cache|ruby-app|ruby-app-v1|site-packages)$/i;
// files whose names say they hold secrets are never read
const SECRET = /password|passwd|credential|secret|\.env|keystore|private.?key|token|login|otp|bank|statement|aadhaar|pan.?card|passport/i;
const MAX_FILES = 1500, MAX_BYTES = 8 * 1024 * 1024, CHUNKS = 10;

function walk(dir: string, depth: number, out: string[]) {
  if (depth > 5 || out.length >= MAX_FILES * 2) return;
  let list: fs.Dirent[] = [];
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  // a code project (its READMEs and notes are not the user's documents)
  if (depth > 0 && list.some((d) => /^(package\.json|\.git|requirements\.txt|pyproject\.toml|build\.gradle|pom\.xml|Cargo\.toml|go\.mod)$/.test(d.name))) return;
  for (const d of list) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) { if (!SKIP_DIR.test(d.name) && !d.name.startsWith(".")) walk(p, depth + 1, out); }
    else if (EXT.test(d.name) && !SECRET.test(d.name) && !/^(readme|changelog|license|contributing|code_of_conduct|security|notice|todo)/i.test(d.name)) out.push(p);
  }
}

async function readText(file: string): Promise<string> {
  const bytes = fs.readFileSync(file);
  if (/\.pdf$/i.test(file)) {
    const { extractText, getDocumentProxy } = await import("unpdf");
    return (await extractText(await getDocumentProxy(new Uint8Array(bytes)), { mergePages: true })).text as string;
  }
  if (/\.docx$/i.test(file)) return (await (await import("mammoth")).extractRawText({ buffer: bytes })).value;
  return bytes.toString("utf8");
}

const chunk = (text: string) => {
  const t = text.replace(/\r/g, "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  const out: string[] = [];
  for (let i = 0; i < t.length && out.length < CHUNKS; i += 700) out.push(t.slice(i, i + 800));
  return out;
};

let running = false;
export async function indexFiles() {
  if (running) return;
  running = true;
  try {
    const files: string[] = [];
    for (const r of ROOTS) walk(r, 0, files);
    // newest first, so the files that matter most are read first
    const stat = files.map((f) => { try { const s = fs.statSync(f); return { f, m: s.mtimeMs, size: s.size }; } catch { return null; } })
      .filter((x): x is { f: string; m: number; size: number } => !!x && x.size > 0 && x.size <= MAX_BYTES)
      .sort((a, b) => b.m - a.m).slice(0, MAX_FILES);
    const old = new Map(load<Entry[]>("fileindex", []).map((e) => [e.path, e]));
    const next: Entry[] = [];
    for (const { f, m } of stat) {
      const prev = old.get(f);
      if (prev && prev.mtime === m) { next.push(prev); continue; }
      try {
        const text = await readText(f);
        if (text.trim()) next.push({ path: f, name: path.basename(f), mtime: m, chunks: chunk(text) });
      } catch { /* unreadable file: skip */ }
      await new Promise((r) => setTimeout(r, 15)); // stay gentle on the PC
    }
    save("fileindex", next);
    console.log(`[ruby] file index: ${next.length} files`);
  } finally {
    running = false;
  }
}

export function startFileIndex() {
  const g = globalThis as { __rubyFiles?: boolean };
  if (g.__rubyFiles) return;
  g.__rubyFiles = true;
  setTimeout(() => indexFiles().catch(() => {}), 60000); // a minute after start-up
  setInterval(() => indexFiles().catch(() => {}), 6 * 3600000);
}

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9ऀ-ൿ]+/).filter((w) => w.length > 2);

function search(query: string): Out {
  const idx = load<Entry[]>("fileindex", []);
  if (!idx.length) return { result: { error: running ? "still reading the files; try again in a few minutes" : "the files have not been read yet; try again in a few minutes" }, verified: false };
  const q = words(query);
  // rarer words count more (a simple inverse document frequency)
  const df = new Map<string, number>();
  for (const w of q) df.set(w, idx.filter((e) => e.name.toLowerCase().includes(w) || e.chunks.some((c) => c.toLowerCase().includes(w))).length);
  const hits: { name: string; path: string; score: number; text: string }[] = [];
  for (const e of idx) {
    const nameL = e.name.toLowerCase();
    for (const c of e.chunks) {
      const cl = c.toLowerCase();
      let s = 0;
      for (const w of q) {
        const idf = Math.log(1 + idx.length / (1 + (df.get(w) ?? 0)));
        if (cl.includes(w)) s += idf;
        if (nameL.includes(w)) s += idf * 1.5;
      }
      // the user's real documents (PDF, Word) rank above loose text files
      if (s > 0) hits.push({ name: e.name, path: e.path, score: s * (/\.(pdf|docx)$/i.test(e.name) ? 1.5 : 1), text: c });
    }
  }
  hits.sort((a, b) => b.score - a.score);
  const seen = new Set<string>(), top = [];
  for (const h of hits) { if (seen.has(h.path)) continue; seen.add(h.path); top.push(h); if (top.length >= 5) break; }
  return { result: { filesRead: idx.length, matches: top.map((h) => ({ file: h.name, path: h.path, passage: h.text.slice(0, 600) })) }, verified: true };
}

export async function runFiles(name: string, i: Record<string, any>, _ctx: Ctx): Promise<Out | null> {
  return name === "search_my_files" ? search(String(i.query)) : null;
}
