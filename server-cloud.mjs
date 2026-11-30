// Internet entry point. Authentication runs before Next, including static files.
import http from "node:http";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import next from "next";
import nextEnv from "@next/env";
import { desktopTools } from "./lib/desktop-tools.mjs";

const dir = path.dirname(fileURLToPath(import.meta.url));
nextEnv.loadEnvConfig(dir);
const password = process.env.RUBY_CLOUD_PASSWORD || "";
if (password.length < 20) throw new Error("Set RUBY_CLOUD_PASSWORD to a unique password of at least 20 characters.");
const origin = new URL(process.env.RUBY_PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || "http://invalid");
if (origin.protocol !== "https:" || origin.pathname !== "/" || origin.username || origin.password || origin.search || origin.hash)
  throw new Error("Set RUBY_PUBLIC_URL to the site's HTTPS origin (no path).");
const companion = process.env.RUBY_COMPANION_TOKEN || "";
if (companion && companion.length < 32) throw new Error("RUBY_COMPANION_TOKEN must contain at least 32 random characters.");
process.env.RUBY_CLOUD = "1";
process.env.RUBY_INTERNAL_TOKEN ||= crypto.randomBytes(32).toString("hex");
process.env.__NEXT_PRIVATE_ORIGIN = origin.origin;
const port = Number(process.env.PORT || 3000);
const signingKey = crypto.createHash("sha256").update(password).digest();
const same = (a, b) => {
  const x = crypto.createHash("sha256").update(a).digest();
  const y = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(x, y);
};
const sign = (value) => crypto.createHmac("sha256", signingKey).update(value).digest("hex");
const authenticated = (req) => {
  const cookie = (req.headers.cookie || "").split(/;\s*/).find((c) => c.startsWith("ruby_cloud="))?.slice(11) || "";
  const [expiry, signature] = cookie.split(".");
  return /^\d+$/.test(expiry || "") && Number(expiry) > Date.now() && same(signature || "", sign(expiry));
};
const login = (message = "") => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Ruby · Sign in</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#020812;color:#cfeeff;font:16px system-ui}form{display:grid;gap:16px;padding:24px;width:min(320px,80vw)}h1{text-align:center;font-weight:300;letter-spacing:.3em}input,button{font:inherit;padding:14px;border-radius:10px;border:1px solid #39708c;background:#071827;color:inherit}button{background:#124562;cursor:pointer}p{color:#ffb2bd}</style><form method="post" action="/__ruby_login"><h1>RUBY</h1><label for="password">Your private password</label><input id="password" name="password" type="password" autocomplete="current-password" required autofocus><button>Sign in</button>${message ? `<p>${message}</p>` : ""}</form></html>`;
const send = (res, status, value, type = "application/json") => {
  res.writeHead(status, { "Content-Type": `${type}; charset=utf-8`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "same-origin" });
  res.end(type === "application/json" ? JSON.stringify(value) : value);
};
async function read(req, limit = 65536) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error("Request too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// At-most-once claims: unacknowledged actions expire and are never replayed.
const jobs = new Map();
let lastPoll = 0;
let lastCommand = null;
const pcStatus = () => ({ cloud: true, configured: !!companion, connected: !!lastPoll && Date.now() - lastPoll < 15000, lastSeenSeconds: lastPoll ? Math.floor((Date.now() - lastPoll) / 1000) : null, lastCommand });
const failures = new Map();
const app = next({ dev: false, dir });
await app.prepare();
const handle = app.getRequestHandler();
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", origin);
    const route = url.pathname;
    if (route === "/healthz" && req.method === "GET") return send(res, 200, { ok: true });
    if (route.startsWith("/__ruby_companion/")) {
      const action = route.slice("/__ruby_companion/".length);
      const auth = req.headers.authorization || "";
      if (action === "request") {
        const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress);
        if (!local || !same(auth, `Bearer ${process.env.RUBY_INTERNAL_TOKEN}`)) return send(res, 401, { error: "Unauthorized" });
        if (req.method !== "POST") return send(res, 405, { error: "Method not allowed" });
        const work = JSON.parse(await read(req));
        if (!desktopTools.has(work.name) || typeof work.input !== "object" || !work.input) return send(res, 400, { error: "Invalid tool" });
        if (!companion || Date.now() - lastPoll > 15000) {
          lastCommand = { name: work.name, phase: "offline", at: new Date().toISOString() };
          return send(res, 200, { result: { error: "Your PC companion is offline. Keep its PowerShell window open and check that it says Connected to cloud Ruby." }, verified: false });
        }
        if (jobs.size >= 8) return send(res, 429, { error: "PC is busy" });
        const id = crypto.randomUUID();
        const timer = setTimeout(() => {
          jobs.delete(id);
          if (!res.destroyed) send(res, 200, { result: { error: "PC action timed out; completion is unknown. Do not retry automatically." }, verified: false });
        }, 45000);
        jobs.set(id, { ...work, id, claimed: false, res, timer });
        lastCommand = { name: work.name, phase: "queued", at: new Date().toISOString() };
        return;
      }
      if (!companion || !same(auth, `Bearer ${companion}`)) return send(res, 401, { error: "Unauthorized" });
      if (action === "poll" && req.method === "GET") {
        lastPoll = Date.now();
        const job = [...jobs.values()].find((j) => !j.claimed);
        if (!job) return send(res, 200, { job: null });
        job.claimed = true;
        lastCommand = { name: job.name, phase: "running", at: new Date().toISOString() };
        return send(res, 200, { job: { id: job.id, name: job.name, input: job.input, ctx: job.ctx } });
      }
      if (action === "result" && req.method === "POST") {
        const { id, output } = JSON.parse(await read(req, 1024 * 1024));
        const job = jobs.get(id);
        if (!job?.claimed) return send(res, 409, { error: "Job expired" });
        if (!output || typeof output.verified !== "boolean" || !("result" in output)) return send(res, 400, { error: "Invalid result" });
        clearTimeout(job.timer);
        jobs.delete(id);
        lastCommand = { name: job.name, phase: "finished", verified: output.verified, at: new Date().toISOString() };
        if (!job.res.destroyed) send(job.res, 200, output);
        return send(res, 200, { ok: true });
      }
      return send(res, 404, { error: "Not found" });
    }
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && req.headers.origin !== origin.origin)
      return send(res, 403, { error: "Origin not allowed" });
    if (route === "/__ruby_login" && req.method === "POST") {
      // A global limit avoids trusting attacker-supplied forwarding headers.
      const key = "login";
      const now = Date.now();
      const previous = failures.get(key);
      const f = previous && previous.until > now ? previous : { count: 0, until: now + 15 * 60000 };
      if (f.count >= 10) return send(res, 429, login("Too many attempts. Try again in 15 minutes."), "text/html");
      const given = new URLSearchParams(await read(req, 4096)).get("password") || "";
      if (!same(given, password)) {
        f.count++;
        failures.set(key, f);
        return send(res, 401, login("Incorrect password."), "text/html");
      }
      failures.delete(key);
      const expiry = String(Date.now() + 8 * 3600000);
      // Lax permits the existing LinkedIn OAuth callback; writes also check Origin.
      res.writeHead(303, { Location: "/", "Cache-Control": "no-store", "Set-Cookie": `ruby_cloud=${expiry}.${sign(expiry)}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=28800` });
      return res.end();
    }
    if (!authenticated(req)) return send(res, route.startsWith("/api/") ? 401 : 200, route.startsWith("/api/") ? { error: "Sign in required" } : login(), route.startsWith("/api/") ? "application/json" : "text/html");
    if (route === "/api/pc-status" && req.method === "GET") return send(res, 200, pcStatus());
    // Neither local-PC privileges nor Next middleware bypass headers are trusted.
    delete req.headers["x-middleware-subrequest"];
    req.headers["x-ruby-client"] = "phone";
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Frame-Options", "DENY");
    return handle(req, res);
  } catch {
    if (!res.headersSent) send(res, 400, { error: "Invalid request" });
    else res.end();
  }
});
server.requestTimeout = 120000;
server.listen(port, "0.0.0.0", () => console.log(`Ruby cloud server listening on port ${port}.`));
