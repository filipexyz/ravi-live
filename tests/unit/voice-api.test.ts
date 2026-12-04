import { afterEach, describe, expect, it, vi } from "vitest";
import { createVoice } from "../../src/renderer/lib/voice.js";

afterEach(() => vi.unstubAllGlobals());

describe("asking the server for the profiles", () => {
  it("asks for all of them, not the first page: the call's own profile may be past it", async () => {
    const asked: Array<{ path: string; body: unknown }> = [];
    vi.stubGlobal("window", { location: { origin: "app://ravi-live" } });
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      asked.push({ path: new URL(request.url).pathname, body: await request.json().catch(() => null) });
      return Response.json({ profiles: [], total: 0, pagination: { limit: 500, offset: 0, total: 0 } });
    });
    await createVoice().api.profiles();
    expect(asked).toEqual([{ path: "/api/v1/voice/profiles/list", body: { limit: "500" } }]);
  });
});
