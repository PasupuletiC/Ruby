import crypto from "crypto";
import { linkedinRedirect } from "@/lib/linkedin";
import { load, save } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Step 1 of connecting LinkedIn: send the user to LinkedIn's sign-in page.
export async function GET(req: Request) {
  const id = process.env.LINKEDIN_CLIENT_ID;
  if (!id) return new Response("Add LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET to .env.local first, then restart Ruby.", { status: 500 });
  const origin = new URL(req.url).origin;
  // One-time check values are remembered on the server (a cookie gets lost with
  // the self-signed certificate). Several are kept, because the browser may load
  // this page twice (pre-loading while you type), and each lasts 10 minutes.
  const state = crypto.randomBytes(16).toString("hex");
  const recent = load<{ state: string; at: number }[]>("linkedin-state", []);
  save("linkedin-state", [...(Array.isArray(recent) ? recent : []).filter((s) => Date.now() - s.at < 10 * 60000).slice(-4), { state, at: Date.now() }]);
  const url = new URL("https://www.linkedin.com/oauth/v2/authorization");
  url.search = new URLSearchParams({ response_type: "code", client_id: id, redirect_uri: linkedinRedirect(origin), scope: "openid profile w_member_social", state }).toString();
  return new Response(null, { status: 302, headers: { Location: url.toString() } });
}
