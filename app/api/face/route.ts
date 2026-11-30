import { load, save } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The owner's face, kept as a few sets of 128 numbers (never a photo) in data/face.json.
// The PC or a PIN-unlocked phone can enroll it (the phone server lets nobody
// else through), so a PC without a camera can use the phone's.
const local = (_req: Request) => true;

export async function GET() {
  return Response.json({ enrolled: load<{ descriptors: number[][] }>("face", { descriptors: [] }).descriptors.length > 0 });
}

export async function POST(req: Request) {
  if (!local(req)) return Response.json({ error: "not allowed" }, { status: 403 });
  const { descriptors } = (await req.json()) as { descriptors: number[][] };
  const ok = Array.isArray(descriptors) && descriptors.length >= 3 && descriptors.every((d) => Array.isArray(d) && d.length === 128 && d.every(Number.isFinite));
  if (!ok) return Response.json({ error: "need at least 3 clear looks at your face" }, { status: 400 });
  save("face", { descriptors: descriptors.slice(0, 10), at: new Date().toISOString() });
  return Response.json({ enrolled: true });
}

export async function DELETE(req: Request) {
  if (!local(req)) return Response.json({ error: "not allowed" }, { status: 403 });
  save("face", { descriptors: [] });
  return Response.json({ enrolled: false });
}
