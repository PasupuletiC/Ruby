import { load, type Task, type Memory, type ActionLog } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Read-only view of what Ruby knows, has scheduled and has done.
export async function GET() {
  return Response.json({
    tasks: load<Task[]>("tasks", []),
    memory: load<Memory[]>("memory", []),
    actions: load<ActionLog[]>("actions", []).slice(-20),
  });
}
