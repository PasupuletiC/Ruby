# RUBY

A personal voice assistant with her own light-figure humanoid.
The HUD (ring, core, field, design dial) is built on the MIT-licensed MIRA-HUD
by Ruben Mouradian (see LICENSE and CREDITS.md), recoloured to ruby; the MIRA
name and branding are not used. The humanoid is original Ruby artwork.

## Cloud hosting

Cloud deployment files are included; this does not mean the app is already live.
The `render.yaml` template selects Render Free and does not provision paid storage.
It is currently a preview configuration: local memory and uploads disappear on
restart/redeploy, and background reminders, Telegram polling and mail watching
are disabled with `RUBY_BACKGROUND=off`. External durable storage and scheduling
must be integrated before using the free deployment for personal data. Free
services also block SMTP email delivery. See https://render.com/docs/free.
Do not select a paid instance or add a paid disk for this setup.

Use the Dockerfile from this directory. Do not deploy as a static site: the app
requires a Node server. Its existing background features require a continuously
running process and durable storage; a request-only function cannot run them as-is.

On Render, the server uses the automatically assigned `RENDER_EXTERNAL_URL`.
Set `RUBY_PUBLIC_URL` only for a custom domain or another host. Set `GROQ_API_KEY`, your home
`RUBY_CITY`, and the environment variables in `.env.cloud.example`. The blueprint
generates separate random login and companion secrets. Find the cloud password
in the host's secret environment settings; never put either secret in a chat or
source repository. `npm run start:cloud` refuses to start without a 20-character
password and an HTTPS public URL. Every app route and asset requires a signed,
8-hour, Secure/HttpOnly login cookie; `/healthz` only returns liveness. The host
terminates HTTPS. Do not expose the internal Node port directly to the internet.

The image excludes local `.env` files, all existing `data/` (including face data,
certificates and conversations) and the local `mcp.json`. Cloud memory starts
empty. Back up durable cloud storage once configured. Migrate selected personal data only
deliberately; do not copy local certificate keys to the cloud.

The app uses Next.js 15, with PostCSS overridden to its patched 8.5.23 release.
Keep dependencies current and rerun the build and dependency audit before
publishing for production. See https://nextjs.org/support-policy. Docker build
and the dependency audit also need to pass on the host; restricted local access
may prevent those checks here.

## Connect this PC to cloud Ruby

On Windows, run `npm run connect:pc` for guided setup. It saves a unique token in
the ignored `.env.local`, copies it to the clipboard for the Render environment
settings, and waits for you to save/deploy that setting. After you press Enter,
it starts a dedicated local Ruby server on loopback port 3456 and the outbound
companion. Keep the terminal open; Ctrl+C disconnects this PC. Local background
jobs are disabled in this companion session. An existing token is reused.
Your cloud login password and the companion token are different secrets.

Manual setup:

1. On this PC, add the cloud `RUBY_PUBLIC_URL` and the same
   `RUBY_COMPANION_TOKEN` to `.env.local`. Keep `RUBY_CLOUD` unset here.
2. Build the updated local app, then run `npm run start`. It listens only on
   `127.0.0.1`. Restart an existing server after changing the environment.
3. In a second terminal in this folder, run `npm run companion`.
4. Open the cloud HTTPS URL in your browser and sign in with the cloud password.

The runner polls outward over HTTPS; no inbound PC port or router forwarding is
needed. Only an explicit allowlist of Ruby's existing tools can be relayed.
Local owner/face checks still apply to sensitive actions. Background missions
cannot execute PC actions through the companion. Stop the runner to disconnect
PC access; rotate the companion token on both sides to revoke it. Never share
the companion token: it grants access to the relayed PC tools. The PC and local
Ruby must remain on for these tools; cloud chat works independently. Cloud
reminders require the scheduling adaptation described above on Render Free.
Timed-out actions are never automatically replayed; inspect the PC before retrying.
Cloud uploads belong to cloud storage; PC file searches use this PC. Attaching a
PC-only path to a cloud email is not supported: upload the document to cloud Ruby
first. Timers appear in the cloud page/Telegram; native Windows alarm sounds
still run only in local Ruby. This first companion supports one PC.

For verification, `npm run test:cloud` tests the login boundary, API protection,
origin checks and the PC relay protocol against a production build with all
background jobs disabled. It uses generated test credentials, never real keys.

## Run
1. Fill in `.env.local`: `GROQ_API_KEY` … `GROQ_API_KEY_5` (free at console.groq.com).
   Optional offline backup: install Ollama and run `ollama pull qwen3:4b`.
2. `npm.cmd install` then `npm.cmd run dev`, open http://localhost:3000 in Chrome or Edge.

## What's inside
| Part | Where |
|---|---|
| Ruby's 3D figure + particle mountains (colours: PALETTE at the top) | `components/RubyBust3D.jsx` |
| Voice in/out, chat bar, FIGURE/HUD toggle | `components/RubyAssistant.tsx` |
| HUD (tap the orb to talk), design dial | `components/MiraWorld.jsx`, `MiraDial.jsx` |
| Brain: Groq keys 1-5, then Ollama offline | `lib/brain.ts` |
| Memory, scheduled tasks, verified-action log | `data/*.json`, `lib/scheduler.ts` |
| Web search (Bing + Google News + Wikipedia), news, read pages | `lib/skills.ts` |
| Open websites, apps (Start menu), files and folders; find files | `lib/skills.ts` |
| Email (send with confirmation, read inbox) - set EMAIL_USER / EMAIL_APP_PASSWORD | `lib/skills.ts` |
| Calendar with spoken reminders | `data/calendar.json` |
| Camera, hand gestures (MediaPipe, runs in the browser), "look" via Groq vision | `components/RubyCamera.tsx` |

## Hand gestures (press CAM)
✋ open hand = talk · ✊ fist = stop · ✌️ peace = switch view · 👍 thumbs up = "yes"

## Voice
- Natural voice: Groq Orpheus. Accept its terms once per Groq account at
  https://console.groq.com/playground?model=canopylabs%2Forpheus-v1-english (until then the browser voice is used).
- Listening: Groq Whisper (stops when you stop talking). WAKE WORD: say "Hey Ruby"; talk over Ruby to interrupt.

## More skills
| Skill | Notes |
|---|---|
| Weather, routes | open-meteo + OpenStreetMap; set RUBY_CITY to fix your home city |
| Music / volume, read my screen | Windows only |
| Documents | DOCUMENTS button: PDF, Word (.docx), text, CSV |
| Daily briefing | say "good morning" |
| Conversation | saved in data/conversation.json |

## Phone (same Wi-Fi)
Set RUBY_PIN (6+ digits) in .env.local, `npm run build`, then `npm run phone` and open the https address it prints.
Other devices must enter the PIN. Normal `npm run dev` / `start` only accept this PC.

## Telegram
Create a bot with @BotFather, put the token in TELEGRAM_BOT_TOKEN, restart, message the bot, and put the chat id it
replies with in TELEGRAM_CHAT_ID. Only that chat is answered. Reminders are sent there too.

## Start with Windows
`powershell -ExecutionPolicy Bypass -File scripts\install-startup.ps1` (undo: `scripts\uninstall-startup.ps1`).
