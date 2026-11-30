import { linkedinConnect } from "@/lib/linkedin";
import { load, save } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const safe = (s: string) => s.replace(/[<>&"]/g, "");
const page = (msg: string) =>
  new Response(`<!doctype html><meta charset="utf-8"><title>Ruby</title><body style="background:#020812;color:#cfeeff;font-family:system-ui;display:grid;place-items:center;min-height:100vh;margin:0"><p style="max-width:420px;text-align:center;font-size:18px">${safe(msg)}</p>`, { headers: { "Content-Type": "text/html; charset=utf-8" } });

// Step 2: LinkedIn sends the user back here with a one-time code.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const saved = load<{ state: string; at: number }[]>("linkedin-state", []);
  const given = url.searchParams.get("state");
  const ok = Array.isArray(saved) && saved.some((s) => s.state === given && Date.now() - s.at < 10 * 60000);
  if (url.searchParams.get("error")) return page(`LinkedIn sign-in was cancelled: ${url.searchParams.get("error_description") || url.searchParams.get("error")}`);
  if (!ok) return page("That sign-in link expired. Open /api/linkedin/login again.");
  save("linkedin-state", []); // each sign-in link works once
  try {
    const name = await linkedinConnect(url.searchParams.get("code") || "", url.origin);
    return page(`LinkedIn connected${name ? ` as ${name}` : ""}. You can close this tab and ask Ruby to post for you.`);
  } catch (e) {
    return page(`Couldn't connect LinkedIn: ${(e as Error).message}`);
  }
}
