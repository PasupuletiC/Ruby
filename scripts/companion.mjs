import nextEnv from "@next/env";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { desktopTools } from "../lib/desktop-tools.mjs";

nextEnv.loadEnvConfig(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));
if (process.env.RUBY_CLOUD === "1") throw new Error("Run the companion on your PC, not the cloud server.");
const cloud = new URL(process.env.RUBY_PUBLIC_URL || "http://invalid");
if (cloud.protocol !== "https:" || cloud.username || cloud.password || cloud.pathname !== "/" || cloud.search || cloud.hash)
  throw new Error("Set RUBY_PUBLIC_URL to your cloud site's HTTPS origin.");
const token = process.env.RUBY_COMPANION_TOKEN || "";
if (token.length < 32) throw new Error("Set RUBY_COMPANION_TOKEN to the same random token as your cloud service (at least 32 characters).");
const local = `http://127.0.0.1:${Number(process.env.RUBY_LOCAL_PORT || 3000)}/api/companion`;
const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
console.log("Ruby PC companion started. Keep the local Ruby server running. Press Ctrl+C to stop PC access.");
let unavailable = false, connected = false;
while (true) {
  try {
    const response = await fetch(new URL("/__ruby_companion/poll", cloud), { headers, cache: "no-store", signal: AbortSignal.timeout(10000), redirect: "error" });
    if (!response.ok) throw new Error("Cloud connection refused");
    const { job } = await response.json();
    if (!connected || unavailable) {
      console.log("Connected to cloud Ruby. PC commands are enabled.");
      connected = true;
      unavailable = false;
    }
    if (job) {
      let output = { result: { error: "PC tool not allowed" }, verified: false };
      if (desktopTools.has(job.name) && !job.ctx?.mission) {
        try {
          const result = await fetch(local, { method: "POST", headers, body: JSON.stringify(job), signal: AbortSignal.timeout(35000), redirect: "error" });
          if (!result.ok) throw new Error("Local Ruby refused the action");
          output = await result.json();
        } catch {
          output = { result: { error: "Local Ruby did not answer. Completion is unknown; do not automatically retry." }, verified: false };
        }
      }
      // Never repeat an action after a network failure. Expired claims stay expired.
      await fetch(new URL("/__ruby_companion/result", cloud), { method: "POST", headers, body: JSON.stringify({ id: job.id, output }), signal: AbortSignal.timeout(10000), redirect: "error" });
    }
  } catch {
    if (!unavailable) { console.error("Cloud connection unavailable. Check the site URL, companion token and network."); unavailable = true; }
  }
  await new Promise((resolve) => setTimeout(resolve, 2000));
}
