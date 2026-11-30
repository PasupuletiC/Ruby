import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const port = 14379;
const base = `http://127.0.0.1:${port}`;
const origin = "https://ruby-test.invalid";
const password = crypto.randomBytes(32).toString("hex");
const token = crypto.randomBytes(32).toString("hex");
const internal = crypto.randomBytes(32).toString("hex");
const bearer = { Authorization: `Bearer ${token}` };
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("cloud authentication and at-most-once PC relay", { timeout: 90000 }, async (t) => {
  const testDir = fs.mkdtempSync(path.join(os.tmpdir(), "ruby-relay-test-"));
  const cleanTestDirectory = () => {
    const absolute = path.resolve(testDir);
    if (!absolute.startsWith(path.resolve(os.tmpdir()) + path.sep) || !path.basename(absolute).startsWith("ruby-relay-test-")) throw new Error("Unexpected test cleanup path");
    fs.rmSync(absolute, { recursive: true, force: true });
  };
  const noKeys = Object.fromEntries(["GROQ_API_KEY", ...Array.from({ length: 8 }, (_, i) => `GROQ_API_KEY_${i + 1}`)].map((name) => [name, ""]));
  const server = spawn(process.execPath, [fileURLToPath(new URL("../server-cloud.mjs", import.meta.url))], {
    cwd: testDir, windowsHide: true,
    env: { ...process.env, ...noKeys, OLLAMA_URL: "http://127.0.0.1:9", PORT: String(port), RUBY_CLOUD_PASSWORD: password, RUBY_PUBLIC_URL: "", RENDER_EXTERNAL_URL: origin, RUBY_COMPANION_TOKEN: token, RUBY_INTERNAL_TOKEN: internal, RUBY_BACKGROUND: "off", NODE_ENV: "production" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let diagnostics = "";
  server.stdout.on("data", (data) => { diagnostics += data; });
  server.stderr.on("data", (data) => { diagnostics += data; });
  t.after(async () => {
    const exited = new Promise((resolve) => server.once("exit", resolve));
    if (server.exitCode === null) { server.kill(); await exited; }
    cleanTestDirectory();
  });
  let ready = false;
  for (let n = 0; n < 120; n++) {
    if (server.exitCode !== null) assert.fail(`Server exited: ${diagnostics}`);
    try { ready = (await fetch(`${base}/healthz`)).ok; } catch {}
    if (ready) break;
    await delay(250);
  }
  assert.ok(ready, "Production server starts");
  assert.equal((await fetch(`${base}/api/history`)).status, 401);
  assert.equal((await fetch(`${base}/api/pc-status`)).status, 401);
  assert.equal((await fetch(`${base}/api/history`, { headers: { "x-middleware-subrequest": "middleware:middleware:middleware:middleware:middleware" } })).status, 401);
  assert.match(await (await fetch(`${base}/_next/private.js`)).text(), /Sign in/);
  assert.equal((await fetch(`${base}/api/history`, { headers: bearer })).status, 401, "Companion secret cannot access personal APIs");
  assert.equal((await fetch(`${base}/__ruby_companion/poll`)).status, 401);
  assert.equal((await fetch(`${base}/__ruby_login`, { method: "POST", body: new URLSearchParams({ password }) })).status, 403);
  assert.equal((await fetch(`${base}/__ruby_login`, { method: "POST", headers: { Origin: origin }, body: new URLSearchParams({ password: "wrong" }) })).status, 401);
  const signedIn = await fetch(`${base}/__ruby_login`, { method: "POST", headers: { Origin: origin }, body: new URLSearchParams({ password }), redirect: "manual" });
  assert.equal(signedIn.status, 303);
  const setCookie = signedIn.headers.get("set-cookie");
  assert.match(setCookie, /Secure; HttpOnly; SameSite=Lax/);
  const cookie = setCookie.split(";")[0];
  const pcStatus = async () => (await fetch(`${base}/api/pc-status`, { headers: { Cookie: cookie } })).json();
  assert.equal((await pcStatus()).connected, false);
  assert.equal((await fetch(`${base}/api/history`, { headers: { Cookie: cookie } })).status, 200);
  const manifest = await fetch(`${base}/manifest.webmanifest`, { headers: { Cookie: cookie } });
  assert.equal(manifest.status, 200);
  assert.equal((await manifest.json()).name, "Ruby");
  assert.equal((await fetch(`${base}/api/companion`, { method: "POST", headers: { Cookie: cookie, Origin: origin, ...bearer }, body: "{}" })).status, 401, "Cloud cannot execute local companion endpoint");
  assert.equal((await fetch(`${base}/api/history`, { headers: { Cookie: `${cookie}x` } })).status, 401);
  assert.equal((await fetch(`${base}/api/face`, { method: "DELETE", headers: { Cookie: cookie, Origin: "https://attacker.invalid" } })).status, 403);
  const internalHeaders = { Authorization: `Bearer ${internal}`, "Content-Type": "application/json" };
  assert.equal((await fetch(`${base}/__ruby_companion/request`, { method: "POST", headers: bearer, body: "{}" })).status, 401);
  assert.equal((await fetch(`${base}/__ruby_companion/request`, { method: "POST", headers: internalHeaders, body: JSON.stringify({ name: "run_shell", input: {} }) })).status, 400, "Only allowlisted desktop tools can be relayed");
  const offline = await fetch(`${base}/__ruby_companion/request`, { method: "POST", headers: internalHeaders, body: JSON.stringify({ name: "system_status", input: {}, ctx: {} }) });
  assert.equal((await offline.json()).verified, false);
  await fetch(`${base}/__ruby_companion/poll`, { headers: bearer });
  const pending = fetch(`${base}/__ruby_companion/request`, { method: "POST", headers: internalHeaders, body: JSON.stringify({ name: "system_status", input: {}, ctx: {} }) });
  let job;
  for (let n = 0; n < 20; n++) {
    job = (await (await fetch(`${base}/__ruby_companion/poll`, { headers: bearer })).json()).job;
    if (job) break;
    await delay(50);
  }
  assert.equal(job?.name, "system_status");
  assert.equal((await (await fetch(`${base}/__ruby_companion/poll`, { headers: bearer })).json()).job, null, "Claim cannot be replayed");
  const output = { result: { test: "PC result" }, verified: true };
  const complete = () => fetch(`${base}/__ruby_companion/result`, { method: "POST", headers: { ...bearer, "Content-Type": "application/json" }, body: JSON.stringify({ id: job.id, output }) });
  assert.equal((await complete()).status, 200);
  assert.deepEqual(await (await pending).json(), output);
  assert.equal((await complete()).status, 409, "Completed job cannot be replayed");
  // Exercise the real chat endpoint after old offline replies, without an AI key.
  fs.mkdirSync(path.join(testDir, "data"), { recursive: true });
  fs.writeFileSync(path.join(testDir, "data", "conversation.json"), JSON.stringify([
    { role: "user", content: "Open Chrome" },
    { role: "assistant", content: "Your PC companion is offline." },
  ]));
  assert.equal((await pcStatus()).connected, true);
  const chat = fetch(`${base}/api/chat`, { method: "POST", headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ text: "open chrome", stream: true }) });
  let appJob;
  for (let n = 0; n < 60; n++) {
    appJob = (await (await fetch(`${base}/__ruby_companion/poll`, { headers: bearer })).json()).job;
    if (appJob) break;
    await delay(100);
  }
  assert.equal(appJob?.name, "open_app", "Chat must request an actual PC action despite old offline history");
  assert.equal(appJob.input.name, "chrome");
  assert.equal((await pcStatus()).lastCommand.phase, "running");
  const result = await fetch(`${base}/__ruby_companion/result`, { method: "POST", headers: { ...bearer, "Content-Type": "application/json" }, body: JSON.stringify({ id: appJob.id, output: { result: { opened: "Google Chrome" }, verified: true } }) });
  assert.equal(result.status, 200);
  const chatResponse = await chat;
  assert.equal(chatResponse.status, 200);
  const events = (await chatResponse.text()).trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(events.at(-1).reply, "Opened Google Chrome on your PC.");
  assert.equal((await pcStatus()).lastCommand.verified, true);
  // Opening a mail website must not ask for inbox credentials or call a provider.
  const emailChat = fetch(`${base}/api/chat`, { method: "POST", headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ text: "open my email", stream: false }) });
  let emailJob;
  for (let n = 0; n < 60; n++) {
    emailJob = (await (await fetch(`${base}/__ruby_companion/poll`, { headers: bearer })).json()).job;
    if (emailJob) break;
    await delay(100);
  }
  assert.equal(emailJob?.name, "open_website");
  assert.equal(emailJob.input.url, "https://mail.google.com/");
  assert.equal((await fetch(`${base}/__ruby_companion/result`, { method: "POST", headers: { ...bearer, "Content-Type": "application/json" }, body: JSON.stringify({ id: emailJob.id, output: { result: { opened: emailJob.input.url }, verified: true } }) })).status, 200);
  assert.equal((await (await emailChat).json()).reply, "Opened Gmail on your PC.");
  for (let n = 0; n < 10; n++) await fetch(`${base}/__ruby_login`, { method: "POST", headers: { Origin: origin }, body: new URLSearchParams({ password: "wrong" }) });
  assert.equal((await fetch(`${base}/__ruby_login`, { method: "POST", headers: { Origin: origin }, body: new URLSearchParams({ password }) })).status, 429);
});

test("local companion rejects unauthenticated, unlisted and background actions", { timeout: 60000 }, async (t) => {
  const localPort = 14380;
  const localBase = `http://127.0.0.1:${localPort}`;
  const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(localPort)], {
    windowsHide: true,
    env: { ...process.env, RUBY_CLOUD: "0", RUBY_BACKGROUND: "off", RUBY_COMPANION_TOKEN: token, NODE_ENV: "production" },
    stdio: ["ignore", "ignore", "ignore"],
  });
  t.after(async () => {
    const exited = new Promise((resolve) => server.once("exit", resolve));
    if (server.exitCode === null) { server.kill(); await exited; }
  });
  let ready = false;
  for (let n = 0; n < 120; n++) {
    if (server.exitCode !== null) assert.fail("Local Next server exited");
    try { ready = (await fetch(`${localBase}/api/face`)).ok; } catch {}
    if (ready) break;
    await delay(250);
  }
  assert.ok(ready);
  const call = (body, headers = {}) => fetch(`${localBase}/api/companion`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  assert.equal((await call({ name: "system_status", input: {} })).status, 401);
  assert.equal((await call({ name: "system_status", input: {} }, { Authorization: "Bearer invalid" })).status, 401);
  assert.equal((await call({ name: "run_shell", input: {} }, bearer)).status, 400);
  assert.equal((await call({ name: "lock_pc", input: {}, ctx: { mission: "background" } }, bearer)).status, 400);
});
