import type { Msg } from "@/lib/brain";
import { load, save } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// What the chat shows: user lines and Ruby's spoken replies (not tool traffic).
export async function GET() {
  const lines = load<Msg[]>("conversation", [])
    .filter((m) => (m.role === "user" || (m.role === "assistant" && !m.tool_calls)) && m.content)
    .map((m) => ({
      who: m.role === "user" ? "you" : "ruby",
      // hide Ruby's mood tag, and show an upload note as just the file's name
      text: String(m.content).replace(/^\s*\[(calm|happy|excited|concerned|thinking)\]\s*/i, "").replace(/^\[I just gave you a document: "(.+?)"[\s\S]*$/, "📄 $1"),
    }));
  return Response.json({ lines: lines.slice(-30) });
}

export async function DELETE() {
  save("conversation", []);
  return Response.json({ ok: true });
}
