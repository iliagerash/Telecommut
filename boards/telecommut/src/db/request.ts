import { getDb } from "@/db";

export function getRequestDb(_locals?: App.Locals) {
  void _locals;
  return getDb();
}
