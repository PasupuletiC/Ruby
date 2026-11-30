// Posting to LinkedIn through LinkedIn's official API ("Share on LinkedIn" +
// "Sign In with LinkedIn using OpenID Connect"). The user signs in once at
// /api/linkedin/login; the token (valid ~60 days) is kept in data/linkedin.json.
// Ruby only posts with confirmed: true, after reading the post to the user.
import { load, save } from "./store";
import type { Ctx } from "./skills";

type Out = { result: unknown; verified: boolean };
type Token = { access: string; expires: number; sub: string; name?: string };

export const linkedinTools = [
  {
    type: "function" as const,
    function: {
      name: "linkedin_post",
      description: "Publish a text post on the user's LinkedIn. Without confirmed: true this only returns the draft: read it to the user and post only after a clear yes. visibility is PUBLIC (default) or CONNECTIONS.",
      parameters: {
        type: "object", required: ["text"],
        properties: { text: { type: "string" }, visibility: { type: ["string", "null"], enum: ["PUBLIC", "CONNECTIONS", null] }, confirmed: { type: ["boolean", "null"] } },
      },
    },
  },
];

export const linkedinRedirect = (origin: string) => process.env.LINKEDIN_REDIRECT_URI || `${origin}/api/linkedin/callback`;

export async function linkedinConnect(code: string, origin: string) {
  const res = await fetch("https://www.linkedin.com/oauth/v2/accessToken", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: linkedinRedirect(origin), client_id: process.env.LINKEDIN_CLIENT_ID!, client_secret: process.env.LINKEDIN_CLIENT_SECRET! }),
  });
  const t = await res.json();
  if (!res.ok) throw new Error(t.error_description || t.error || `LinkedIn ${res.status}`);
  const me = await fetch("https://api.linkedin.com/v2/userinfo", { headers: { Authorization: `Bearer ${t.access_token}` } }).then((r) => r.json());
  if (!me.sub) throw new Error("LinkedIn did not return your profile id");
  save<Token>("linkedin", { access: t.access_token, expires: Date.now() + (t.expires_in ?? 5184000) * 1000, sub: me.sub, name: me.name });
  return me.name as string;
}

async function post(i: Record<string, any>): Promise<Out> {
  const text = String(i.text ?? "").trim();
  const visibility = i.visibility === "CONNECTIONS" ? "CONNECTIONS" : "PUBLIC";
  if (!text) return { result: { error: "the post is empty" }, verified: false };
  if (text.length > 3000) return { result: { error: "LinkedIn posts can be at most 3000 characters" }, verified: false };
  if (!process.env.LINKEDIN_CLIENT_ID) return { result: { error: "LinkedIn is not set up: add LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET to .env.local." }, verified: false };
  const tok = load<Token | null>("linkedin", null);
  if (!tok || tok.expires < Date.now()) return { result: { error: "LinkedIn is not connected (or the 60-day sign-in ran out). Ask the user to open http://localhost:3000/api/linkedin/login on the PC." }, verified: false };
  if (i.confirmed !== true) return { result: { needsConfirmation: true, draft: { text, visibility, as: tok.name }, say: "Read the post to the user and ask whether to publish it." }, verified: false };
  const res = await fetch("https://api.linkedin.com/v2/ugcPosts", {
    method: "POST",
    headers: { Authorization: `Bearer ${tok.access}`, "Content-Type": "application/json", "X-Restli-Protocol-Version": "2.0.0" },
    body: JSON.stringify({
      author: `urn:li:person:${tok.sub}`,
      lifecycleState: "PUBLISHED",
      specificContent: { "com.linkedin.ugc.ShareContent": { shareCommentary: { text }, shareMediaCategory: "NONE" } },
      visibility: { "com.linkedin.ugc.MemberNetworkVisibility": visibility },
    }),
  });
  if (!res.ok) return { result: { error: `LinkedIn said ${res.status}: ${(await res.text()).slice(0, 200)}` }, verified: false };
  const id = res.headers.get("x-restli-id") || (await res.json().catch(() => ({}))).id;
  return { result: { posted: true, link: id ? `https://www.linkedin.com/feed/update/${id}/` : undefined }, verified: !!id };
}

export async function runLinkedin(name: string, i: Record<string, any>, _ctx: Ctx): Promise<Out | null> {
  return name === "linkedin_post" ? post(i) : null;
}
