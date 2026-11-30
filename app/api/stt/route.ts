import { groqKeyList } from "@/lib/store";

export const runtime = "nodejs";

// Speech to text via Groq Whisper. Body: the recorded audio (webm/ogg/mp4/wav).
export async function POST(req: Request) {
  const type = req.headers.get("content-type") || "audio/webm";
  const audio = Buffer.from(await req.arrayBuffer());
  if (audio.length < 2000) return Response.json({ text: "" });
  const ext = type.includes("mp4") ? "mp4" : type.includes("ogg") ? "ogg" : type.includes("wav") ? "wav" : "webm";
  let last = "";
  for (const key of groqKeyList()) {
    const form = new FormData();
    form.append("model", process.env.GROQ_STT_MODEL || "whisper-large-v3-turbo");
    form.append("file", new Blob([audio], { type }), `speech.${ext}`);
    form.append("response_format", "json");
    const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
      method: "POST", headers: { Authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(30000),
    }).catch(() => null);
    if (res?.ok) return Response.json({ text: ((await res.json()).text || "").trim() });
    last = res ? (await res.text()).slice(0, 200) : "network error";
  }
  return Response.json({ error: last || "no Groq key" }, { status: 503 });
}
