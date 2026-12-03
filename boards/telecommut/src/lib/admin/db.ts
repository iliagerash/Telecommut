/** The board's database and form reading for the admin pages (the shared admin code calls them `boardDb` and `readForm`). */
import { bindings } from "@/lib/env";

export function boardDb(): D1Database {
  return bindings().DB;
}

/** The posted form, or an empty one when the body isn't a form (so bad requests get a normal answer, not a 500). */
export async function readForm(request: Request): Promise<FormData> {
  try {
    return await request.formData();
  } catch {
    return new FormData();
  }
}
