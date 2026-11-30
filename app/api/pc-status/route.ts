export const dynamic = "force-dynamic";

// Cloud status is provided by server-cloud.mjs, which owns the relay connection.
export function GET() {
  return Response.json({ cloud: false });
}
