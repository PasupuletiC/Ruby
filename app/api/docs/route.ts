import { addDocument } from "@/lib/skills2";
import { load, save } from "@/lib/store";
import type { Msg } from "@/lib/brain";

export const runtime = "nodejs";

// Upload a PDF, Word (.docx) or text file for Ruby to read.
export async function POST(req: Request) {
  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return Response.json({ error: "no file" }, { status: 400 });
  if (file.size > 25 * 1024 * 1024) return Response.json({ error: "file is over 25 MB" }, { status: 400 });
  if (!/\.(pdf|docx|txt|md|csv)$/i.test(file.name)) return Response.json({ error: "use a PDF, Word (.docx), text or CSV file" }, { status: 400 });
  try {
    const doc = await addDocument(file.name, Buffer.from(await file.arrayBuffer()));
    // Tell the conversation, so "this is my resume" right after makes sense to Ruby.
    save("conversation", [
      ...load<Msg[]>("conversation", []),
      { role: "user", content: `[I just gave you a document: "${file.name}". Use search_documents to read it, or jobs_for_resume if it is my resume.]` },
      { role: "assistant", content: `[calm] I've read ${file.name}.` },
    ]);
    return Response.json(doc);
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}
