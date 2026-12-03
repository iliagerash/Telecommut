import { createAuth } from "@/auth/config";

/** Per request: cheap, and it keeps Worker env/bindings out of module scope. */
export function getAuth(_locals?: App.Locals) {
  void _locals;
  return createAuth();
}
