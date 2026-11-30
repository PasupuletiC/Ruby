import crypto from "node:crypto";
import { runTool } from "@/lib/brain";
import { desktopTools } from "@/lib/desktop-tools.mjs";
import { logAction } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Used only by the companion runner against a loopback-only local Next server.
export async function POST(req: Request) {
  const token = process.env.RUBY_COMPANION_TOKEN || "";
  const digest = (s: string) => crypto.createHash("sha256").update(s).digest();
  if (process.env.RUBY_CLOUD === "1" || token.length < 32 || !crypto.timingSafeEqual(digest(req.headers.get("authorization") || ""), digest(`Bearer ${token}`)))
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const { name, input, ctx } = await req.json();
    if (!desktopTools.has(name) || !input || typeof input !== "object" || Array.isArray(input) || ctx?.mission)
      return Response.json({ error: "Tool not allowed" }, { status: 400 });
    const output = await runTool(name, input, { channel: "pc" });
    logAction({ at: new Date().toISOString(), tool: name, input, result: JSON.stringify(output), verified: output.verified });
    return Response.json(output);
  } catch {
    return Response.json({ result: { error: "PC action failed. Check the PC before retrying." }, verified: false });
  }
}
