/**
 * Test stand-in for the `cloudflare:workers` module. tests/setup.ts fills the bindings
 * (a Miniflare D1 and R2); they live on globalThis so modules reloaded by `vi.resetModules()` see them.
 */
const store = globalThis as unknown as { __testEnv?: Record<string, unknown> };
store.__testEnv ??= {};

export const env = store.__testEnv;
