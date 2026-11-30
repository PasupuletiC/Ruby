import { think, trimHistory, type Msg } from "@/lib/brain";
import { load, save } from "@/lib/store";

export const runtime = "nodejs";

// The conversation is kept on the server (data/conversation.json) so it survives
// closing the page and is shared by every screen Ruby runs on.
// With stream: true the reply comes back as lines of JSON while it is written:
//   {"mood":"happy"}  {"text":"..."}  ...  {"done":true,"reply":"...","provider":"..."}
export async function POST(req: Request) {
  const { text, image, tz, stream } = (await req.json()) as { text: string; image?: string; tz?: string; stream?: boolean };
  // set by the phone server (never by the browser): this PC, or a PIN-unlocked phone
  const channel = req.headers.get("x-ruby-client") === "phone" ? "phone" : "pc";
  const history = load<Msg[]>("conversation", []);
  history.push({ role: "user", content: text });
  const run = (live = {}) =>
    think(trimHistory(history, 40), { image, tz, channel }, live).then((out) => {
      save("conversation", trimHistory(out.messages, 80));
      return out;
    });

  if (!stream) {
    try {
      const out = await run();
      return Response.json({ reply: out.reply, mood: out.mood, provider: out.provider });
    } catch (e) {
      return Response.json({ error: (e as Error).message }, { status: 500 });
    }
  }

  const enc = new TextEncoder();
  const body = new ReadableStream({
    async start(c) {
      const send = (o: object) => c.enqueue(enc.encode(JSON.stringify(o) + "\n"));
      try {
        const out = await run({ onText: (t: string) => send({ text: t }), onMood: (m: string) => send({ mood: m }) });
        send({ done: true, reply: out.reply, mood: out.mood, provider: out.provider });
      } catch (e) {
        send({ error: (e as Error).message });
      }
      c.close();
    },
  });
  return new Response(body, { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" } });
}
