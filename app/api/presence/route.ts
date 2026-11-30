import { load, type Task, type Memory } from "@/lib/store";
import { ownerSeen, lastOwnerSeen } from "@/lib/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The camera saw a face: is it the owner? Distance between face descriptors
// below 0.5 is the same person (face-api's usual threshold; stricter = safer).
const dist = (a: number[], b: number[]) => Math.sqrt(a.reduce((s, x, i) => s + (x - b[i]) ** 2, 0));
const AWAY = 20 * 60000;

function welcome(since: number) {
  const name = /name is (\w+)/i.exec(load<Memory[]>("memory", []).map((m) => m.text).join(" "))?.[1] ?? "";
  const news = load<Task[]>("tasks", []).filter((t) => t.alert && t.lastRunAt && new Date(t.lastRunAt).getTime() > since).map((t) => t.lastResult ?? "");
  const count = (re: RegExp) => news.filter((n) => re.test(n)).length;
  const parts = [
    [count(/job match|new jobs match/i), "new job match", "new job matches"],
    [count(/^LinkedIn:|LinkedIn updates/i), "LinkedIn update", "LinkedIn updates"],
    [count(/^New email|new emails/i), "new email", "new emails"],
  ].filter(([n]) => (n as number) > 0).map(([n, one, many]) => `${n} ${n === 1 ? one : many}`);
  const away = since ? "While you were away: " : "";
  return `Welcome back${name ? `, ${name}` : ""}.${parts.length ? ` ${away}${parts.join(", ")}.` : ""}`;
}

export async function POST(req: Request) {
  const { descriptor } = (await req.json()) as { descriptor: number[] };
  const saved = load<{ descriptors: number[][] }>("face", { descriptors: [] }).descriptors;
  if (!saved.length || !Array.isArray(descriptor) || descriptor.length !== 128) return Response.json({ owner: false, enrolled: saved.length > 0 });
  const best = Math.min(...saved.map((d) => dist(d, descriptor)));
  const owner = best < 0.5;
  let greet: string | undefined;
  if (owner) {
    const before = lastOwnerSeen();
    // greet when the owner comes back after a while (not on every look)
    if (!before || Date.now() - before > AWAY) greet = welcome(before || Date.now() - 12 * 3600000);
    ownerSeen();
  }
  return Response.json({ owner, enrolled: true, distance: Math.round(best * 100) / 100, greet });
}
