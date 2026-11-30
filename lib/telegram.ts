// Ruby on Telegram. Set TELEGRAM_BOT_TOKEN (from @BotFather) and TELEGRAM_CHAT_ID
// (Ruby tells you yours the first time you message the bot). Only that one chat
// is answered, because Ruby can act on this PC. Text and voice messages work;
// finished reminders are sent here too.
import { think, trimHistory, type Msg } from "./brain";
import { load, save, groqKeyList } from "./store";

const API = () => `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}`;
const owner = () => process.env.TELEGRAM_CHAT_ID?.trim();

export async function telegramSend(text: string, chatId = owner()) {
  if (!process.env.TELEGRAM_BOT_TOKEN || !chatId || !text) return;
  await fetch(`${API()}/sendMessage`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text: text.slice(0, 4000) }),
  }).catch(() => {});
}

async function transcribe(fileId: string): Promise<string> {
  const f = await (await fetch(`${API()}/getFile?file_id=${fileId}`)).json();
  if (!f.ok) return "";
  const audio = await (await fetch(`https://api.telegram.org/file/bot${process.env.TELEGRAM_BOT_TOKEN}/${f.result.file_path}`)).arrayBuffer();
  for (const key of groqKeyList()) {
    const form = new FormData();
    form.append("model", "whisper-large-v3-turbo");
    form.append("file", new Blob([audio], { type: "audio/ogg" }), "voice.ogg");
    const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", { method: "POST", headers: { Authorization: `Bearer ${key}` }, body: form }).catch(() => null);
    if (res?.ok) return ((await res.json()).text || "").trim();
  }
  return "";
}

async function handle(msg: any) {
  const chatId = String(msg.chat.id);
  if (chatId !== owner()) {
    await telegramSend(`Hi! I'm Ruby. To let me answer you here, add this line to ruby-app\\.env.local and restart Ruby:\nTELEGRAM_CHAT_ID=${chatId}`, chatId);
    return;
  }
  let text: string = msg.text || msg.caption || "";
  if (!text && (msg.voice || msg.audio)) {
    text = await transcribe((msg.voice || msg.audio).file_id);
    if (!text) return telegramSend("Sorry, I couldn't hear that voice message.");
  }
  if (!text) return;
  if (text === "/start") return telegramSend("Ruby is connected. Ask me anything.");
  fetch(`${API()}/sendChatAction`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: chatId, action: "typing" }) }).catch(() => {});
  const history = load<Msg[]>("telegram", []);
  history.push({ role: "user", content: text });
  try {
    const tz = process.env.RUBY_TZ || Intl.DateTimeFormat().resolvedOptions().timeZone;
    const out = await think(trimHistory(history, 30), { tz, channel: "telegram" });
    save("telegram", trimHistory(out.messages, 60));
    await telegramSend(out.reply || "Done.");
  } catch (e) {
    await telegramSend(`Sorry, my brain is busy right now (${(e as Error).message.slice(0, 120)}). Try again in a minute.`);
  }
}

export function startTelegram() {
  const g = globalThis as { __rubyTelegram?: boolean };
  if (!process.env.TELEGRAM_BOT_TOKEN || g.__rubyTelegram) return;
  g.__rubyTelegram = true;
  let offset = 0;
  (async function poll() {
    for (;;) {
      try {
        const res = await fetch(`${API()}/getUpdates?timeout=25&offset=${offset}`, { signal: AbortSignal.timeout(35000) });
        const data = await res.json();
        if (!data.ok) { await new Promise((r) => setTimeout(r, 10000)); continue; }
        for (const u of data.result) {
          offset = u.update_id + 1;
          if (u.message) await handle(u.message).catch(() => {});
        }
      } catch {
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  })();
}
