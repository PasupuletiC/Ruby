import { groqKeyList } from "@/lib/store";

export const runtime = "nodejs";

// Natural voice via Groq Orpheus. Returns 503 when no key can use it (e.g. its
// terms aren't accepted yet), and the page falls back to the browser's voice.
export async function POST(req: Request) {
  const { text } = (await req.json()) as { text: string };
  const input = String(text || "").slice(0, 1200);
  let last = "";
  for (const key of groqKeyList()) {
    const res = await fetch("https://api.groq.com/openai/v1/audio/speech", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: process.env.GROQ_TTS_MODEL || "canopylabs/orpheus-v1-english", voice: process.env.GROQ_TTS_VOICE || "autumn", input, response_format: "wav" }),
      signal: AbortSignal.timeout(30000),
    }).catch(() => null);
    if (res?.ok) return new Response(res.body, { headers: { "Content-Type": "audio/wav", "Cache-Control": "no-store" } });
    last = res ? (await res.text()).slice(0, 200) : "network error";
  }
  return Response.json({ error: last || "no Groq key" }, { status: 503 });
}
