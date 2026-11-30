// Interactive Windows setup. Secrets stay in .env.local and the clipboard.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import nextEnv from "@next/env";

if (process.argv.includes("--help")) {
  console.log("Usage: npm run connect:pc [-- https://your-ruby.onrender.com]\nSets up the PC token, then starts a loopback-only Ruby server and the outbound companion. Ctrl+C disconnects this PC.");
  process.exit(0);
}
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
nextEnv.loadEnvConfig(appDir);
if (process.platform !== "win32") throw new Error("Run this launcher on your Windows PC.");
if (process.env.RUBY_CLOUD === "1") throw new Error("Remove RUBY_CLOUD=1 on this PC; it is only for the cloud server.");
const cloud = new URL(process.argv[2] || process.env.RUBY_PUBLIC_URL || "https://ruby-2nmw.onrender.com");
if (cloud.protocol !== "https:" || cloud.pathname !== "/" || cloud.username || cloud.password || cloud.search || cloud.hash)
  throw new Error("Use your Ruby site's HTTPS origin without a path.");
const token = process.env.RUBY_COMPANION_TOKEN?.trim() || crypto.randomBytes(32).toString("hex");
if (token.length < 32 || /[\r\n]/.test(token)) throw new Error("The companion token must contain at least 32 characters.");
const port = Number(process.env.RUBY_LOCAL_PORT || 3456);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("RUBY_LOCAL_PORT must be a port between 1024 and 65535.");
const envPath = path.join(appDir, ".env.local");
let contents = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8") : "";
for (const [key, value] of Object.entries({ RUBY_PUBLIC_URL: cloud.origin, RUBY_COMPANION_TOKEN: token, RUBY_LOCAL_PORT: String(port) })) {
  const pattern = new RegExp(`^(?:export\\s+)?${key}\\s*=.*$`, "gm");
  // Quotes preserve special characters in an existing token.
  const entry = `${key}=${JSON.stringify(value)}`;
  if (pattern.test(contents)) contents = contents.replace(pattern, () => entry);
  else contents += `${contents && !contents.endsWith("\n") ? "\n" : ""}${entry}\n`;
}
fs.writeFileSync(envPath, contents, { mode: 0o600 });
const clipboard = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Set-Clipboard -Value ([Console]::In.ReadToEnd())"], {
  input: token, windowsHide: true, stdio: ["pipe", "ignore", "pipe"], timeout: 10000,
});
if (clipboard.error || clipboard.status !== 0) throw new Error("Unable to copy the token. It is saved as RUBY_COMPANION_TOKEN in .env.local; copy only that value into Render.");
console.log(`PC connection details saved for ${cloud.origin}.\nThe connection token is copied to your clipboard.\n\nIn Render: Ruby > Environment > Add Environment Variable\n  Key: RUBY_COMPANION_TOKEN\n  Value: paste from your clipboard (Ctrl+V)\nSave and deploy, then wait for the service to show Live.\nKeep this token private; it permits the cloud to use Ruby's PC tools.`);
const prompt = createInterface({ input: process.stdin, output: process.stdout });
await prompt.question("\nAfter Render shows Live, press Enter here to connect this PC...");
prompt.close();
if (!fs.existsSync(path.join(appDir, ".next", "BUILD_ID"))) throw new Error("Run npm run build, then run this launcher again.");

const env = { ...process.env, RUBY_CLOUD: "0", RUBY_BACKGROUND: "off", RUBY_PUBLIC_URL: cloud.origin, RUBY_COMPANION_TOKEN: token, RUBY_LOCAL_PORT: String(port), NODE_ENV: "production" };
// Dedicated port avoids interfering with an existing local Ruby session.
const local = spawn(process.execPath, [path.join(appDir, "node_modules", "next", "dist", "bin", "next"), "start", "-H", "127.0.0.1", "-p", String(port)], { cwd: appDir, env, windowsHide: true, stdio: "inherit" });
let runner;
const stop = () => { runner?.kill(); local.kill(); };
process.on("SIGINT", () => { stop(); process.exit(0); });
process.on("SIGTERM", () => { stop(); process.exit(0); });
process.on("exit", stop);
local.on("error", () => { console.error("Unable to start local Ruby."); process.exit(1); });
local.on("exit", () => { console.error("Local Ruby stopped; PC access is disconnected."); process.exit(1); });
let ready = false;
for (let attempt = 0; attempt < 100; attempt++) {
  try {
    const result = await fetch(`http://127.0.0.1:${port}/api/companion`, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ name: "_connection_check", input: {} }), signal: AbortSignal.timeout(1000),
    });
    ready = result.status === 400 && (await result.json()).error === "Tool not allowed";
    if (ready) break;
  } catch {}
  await new Promise((resolve) => setTimeout(resolve, 300));
}
if (!ready) { console.error("Local companion did not become ready. Check whether its port is already in use."); process.exit(1); }
runner = spawn(process.execPath, [path.join(appDir, "scripts", "companion.mjs")], { cwd: appDir, env, windowsHide: true, stdio: "inherit" });
runner.on("error", () => { console.error("Unable to start the companion."); process.exit(1); });
runner.on("exit", () => { console.error("PC companion stopped."); process.exit(1); });
console.log("\nLocal Ruby is ready. Keep this window open for PC access. Press Ctrl+C to disconnect.");
