// Ruby for your phone (same Wi-Fi): `npm run build` once, then `npm run phone`.
// - HTTPS (self-signed), because phones only allow the microphone and camera on HTTPS
// - every device other than this PC must enter RUBY_PIN (set it in .env.local) first,
//   because Ruby can open things on this PC and send email
// Run this INSTEAD of `npm run start`, not alongside it.
import https from "https";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import next from "next";
import nextEnv from "@next/env";
import selfsigned from "selfsigned";

const dir = path.dirname(fileURLToPath(import.meta.url));
nextEnv.loadEnvConfig(dir);
const PIN = (process.env.RUBY_PIN || "").trim();
const PORT = Number(process.env.RUBY_PHONE_PORT || 3443);
if (!/^\d{6,}$/.test(PIN)) {
  console.error("Set RUBY_PIN in .env.local to a number with at least 6 digits, then run again.");
  process.exit(1);
}

// Already running (e.g. the desktop app started it)? Then do nothing: two copies
// would both send every reminder and notification.
import net from "net";
const inUse = await new Promise((r) => { const c = net.connect(PORT, "127.0.0.1"); c.on("connect", () => { c.destroy(); r(true); }); c.on("error", () => r(false)); });
if (inUse) { console.log(`Ruby is already running on port ${PORT}.`); process.exit(0); }

// Certificates. Ruby has her own small certificate authority (data/ruby-ca.json,
// made once). Installed on a phone once (/ruby-ca.crt), it makes Ruby trusted
// there, which browsers need before they allow the camera and microphone. The
// server's own certificate is signed by it and lists this PC's current
// addresses; it is remade when they change (a new USB-tethering address).
// The CA's private key never leaves data/; it can only vouch for Ruby's own
// certificate (pathLen 0) and is valid 10 years.
const caFile = path.join(dir, "data", "ruby-ca.json");
const certFile = path.join(dir, "data", "phone-cert.json");
fs.mkdirSync(path.dirname(caFile), { recursive: true });
let ca;
try {
  ca = JSON.parse(fs.readFileSync(caFile, "utf8"));
} catch {
  const g = await selfsigned.generate([{ name: "commonName", value: "Ruby Local CA (this PC only)" }, { name: "organizationName", value: "Ruby" }], {
    days: 3650, keySize: 2048, algorithm: "sha256",
    extensions: [{ name: "basicConstraints", cA: true, pathLenConstraint: 0, critical: true }, { name: "keyUsage", keyCertSign: true, cRLSign: true, digitalSignature: true, critical: true }],
  });
  ca = { key: g.private, cert: g.cert };
  fs.writeFileSync(caFile, JSON.stringify(ca));
}
const addresses = () => [...new Set(Object.values(os.networkInterfaces()).flat().filter((n) => n && n.family === "IPv4").map((n) => n.address))].sort();
async function serverCert() {
  const ips = addresses();
  try {
    const c = JSON.parse(fs.readFileSync(certFile, "utf8"));
    // still good: made by this CA, for these addresses, not expiring within a month
    if (c.ca === ca.cert.slice(-80) && JSON.stringify(c.ips) === JSON.stringify(ips) && c.expires > Date.now() + 30 * 86400000) return c;
  } catch {}
  const g = await selfsigned.generate([{ name: "commonName", value: "Ruby" }], {
    days: 390, keySize: 2048, algorithm: "sha256", ca: { key: ca.key, cert: ca.cert },
    extensions: [
      { name: "basicConstraints", cA: false, critical: true },
      { name: "keyUsage", digitalSignature: true, keyEncipherment: true, critical: true },
      { name: "extKeyUsage", serverAuth: true },
      { name: "subjectAltName", altNames: [{ type: 2, value: "localhost" }, ...ips.map((ip) => ({ type: 7, ip }))] },
    ],
  });
  const c = { key: g.private, cert: g.cert, ips, expires: Date.now() + 389 * 86400000, ca: ca.cert.slice(-80) };
  fs.writeFileSync(certFile, JSON.stringify(c));
  return c;
}
const cert = await serverCert();
// the public half, for the desktop installer to trust on this PC
fs.writeFileSync(path.join(dir, "data", "ruby-ca.crt"), ca.cert);

const app = next({ dev: false, dir });
const handle = app.getRequestHandler();
await app.prepare();

const token = crypto.createHmac("sha256", PIN).update("ruby-phone").digest("hex");
const fails = new Map(); // ip -> { n, until }
const isLocal = (ip) => ip === "::1" || ip === "127.0.0.1" || ip === "::ffff:127.0.0.1";
const cookieOk = (req) => (req.headers.cookie || "").split(/;\s*/).some((c) => c === `ruby_pin=${token}`);

const page = (msg = "") => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Ruby</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#020812;color:#cfeeff;font-family:system-ui}
form{display:grid;gap:12px;padding:24px;width:min(320px,calc(100% - 32px))}h1{font-weight:300;letter-spacing:.4em;text-align:center;color:#39c6ff}
input,button{font-size:18px;padding:12px;border-radius:12px;border:1px solid #2a7fb0;background:#04101f;color:#fff;text-align:center}
button{background:#0b3a5c;cursor:pointer}p{color:#ff8fa8;text-align:center;margin:0}</style>
<form method="post" action="/__ruby_pin"><h1>RUBY</h1><input name="pin" type="password" inputmode="numeric" autocomplete="current-password" placeholder="PIN" autofocus aria-label="PIN"><button>Unlock</button>${msg ? `<p>${msg}</p>` : ""}<a href="/ruby-ca.crt" style="color:#6fcfff;text-align:center;font-size:14px">First time on this phone? Install Ruby's certificate (lets the camera and mic work)</a></form>`;

const server = https.createServer({ key: cert.key, cert: cert.cert }, (req, res) => {
  const ip = req.socket.remoteAddress || "";
  // Ruby's certificate authority, to install on the phone once (public, no PIN)
  if (req.url === "/ruby-ca.crt") {
    res.writeHead(200, { "Content-Type": "application/x-x509-ca-cert", "Content-Disposition": 'attachment; filename="ruby-ca.crt"' });
    return res.end(ca.cert);
  }
  // tell Ruby where a request came from; whatever the browser sent is replaced
  req.headers["x-ruby-client"] = isLocal(ip) ? "pc" : "phone";
  if (isLocal(ip) || cookieOk(req)) return handle(req, res);

  const f = fails.get(ip) || { n: 0, until: 0 };
  if (f.until > Date.now()) { res.writeHead(429, { "Content-Type": "text/html" }); return res.end(page("Too many tries. Wait 15 minutes.")); }
  if (req.method === "POST" && req.url === "/__ruby_pin") {
    let body = "";
    req.on("data", (d) => { body += d; if (body.length > 1000) req.destroy(); });
    req.on("end", () => {
      const given = new URLSearchParams(body).get("pin") || "";
      const ok = given.length === PIN.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(PIN));
      if (ok) {
        fails.delete(ip);
        res.writeHead(303, { Location: "/", "Set-Cookie": `ruby_pin=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=31536000` });
        return res.end();
      }
      f.n++;
      if (f.n >= 8) { f.until = Date.now() + 15 * 60000; f.n = 0; }
      fails.set(ip, f);
      res.writeHead(401, { "Content-Type": "text/html" });
      res.end(page("Wrong PIN."));
    });
    return;
  }
  // API calls without the cookie are refused outright; pages get the PIN screen.
  if ((req.url || "").startsWith("/api/")) { res.writeHead(401); return res.end("PIN required"); }
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end(page());
});
server.listen(PORT, "0.0.0.0", () => {
  const lan = Object.values(os.networkInterfaces()).flat().filter((n) => n && n.family === "IPv4" && !n.internal).map((n) => n.address);
  console.log(`Ruby (phone mode) is running.\n  On this PC:  https://localhost:${PORT}\n${lan.map((a) => `  On your phone:  https://${a}:${PORT}`).join("\n")}\nFirst time on a phone: open https://<address>:${PORT}/ruby-ca.crt and install it as a CA certificate.`);
});
// a new address (USB tethering turned on again): remake the certificate, no restart
let known = JSON.stringify(addresses());
setInterval(async () => {
  const now = JSON.stringify(addresses());
  if (now === known) return;
  known = now;
  try {
    const c = await serverCert();
    server.setSecureContext({ key: c.key, cert: c.cert });
    console.log("[ruby] new address, certificate updated:", c.ips.join(", "));
  } catch (e) {
    console.error("[ruby] certificate update failed:", e.message);
  }
}, 15000);
