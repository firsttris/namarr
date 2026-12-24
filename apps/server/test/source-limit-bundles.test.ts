import { expect, it, vi } from "vitest";

it("AniDB: der gemeinsame Abstand gilt auch über die zwei Bündel hinweg (server.ts und Start)", async () => {
  const at: number[] = [];
  const fetch = (async () => {
    at.push(Date.now());
    return new Response("ok");
  }) as unknown as typeof globalThis.fetch;
  // Each bundle carries its own copy of the module
  const one = await import("../../../packages/providers/src/http.ts");
  vi.resetModules();
  const two = await import("../../../packages/providers/src/http.ts");
  expect(one.ProviderHttp).not.toBe(two.ProviderHttp);
  const options = { fetch, minTime: 400, maxConcurrent: 1, sharedLimit: true };
  const [a, b] = [new one.ProviderHttp("anidb", options), new two.ProviderHttp("anidb", options)];
  await Promise.all([a.request("http://x/1"), b.request("http://x/2")]);
  expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(390);
});
