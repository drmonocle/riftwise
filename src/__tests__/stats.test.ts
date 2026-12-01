import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The server keeps only the two newest stats builds, so a long-running app must notice a new one.
describe("stats loader", () => {
  let current = "v1";
  const files: Record<string, unknown> = {};
  const fetchMock = vi.fn(async (url: string) => {
    if (url.endsWith("/latest.json")) return new Response(JSON.stringify({ version: current }));
    const hit = Object.keys(files).find((k) => url.endsWith(k));
    return hit ? new Response(JSON.stringify(files[hit])) : new Response("", { status: 404 });
  });

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["Date"] });
    current = "v1";
    for (const k of Object.keys(files)) delete files[k];
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("retries with the new build when the old one was removed", async () => {
    files["/v1/records.json"] = { built: "v1" };
    const { load } = await import("../stats");
    expect(await load("records.json")).toEqual({ built: "v1" });

    // Overnight: v2 is built and v1 deleted, while the app stays open.
    current = "v2";
    delete files["/v1/records.json"];
    files["/v2/titles.json"] = [{ t: "Worlds 2025" }];
    expect(await load("titles.json")).toEqual([{ t: "Worlds 2025" }]);
  });


  it("re-checks the current build after an hour", async () => {
    files["/v1/meta.json"] = { version: "v1" };
    files["/v2/meta.json"] = { version: "v2" };
    const { loadStatsMeta } = await import("../stats");
    expect(await loadStatsMeta()).toEqual({ version: "v1" });

    current = "v2";
    expect(await loadStatsMeta()).toEqual({ version: "v1" }); // still within the hour
    vi.setSystemTime(Date.now() + 61 * 60 * 1000);
    expect(await loadStatsMeta()).toEqual({ version: "v2" });
  });

  it("loads moves-live.json when available and falls back to the versioned file", async () => {
    files["/moves-live.json"] = { since: "2026-07-03", list: [{ d: "2026-11-30", n: "Mikyx" }], expiring: [] };
    files["/v1/hub/moves.json"] = { since: "2026-07-03", list: [{ d: "2026-10-16", n: "SanSan" }], expiring: [] };
    const { loadLiveMoves } = await import("../stats");
    expect(await loadLiveMoves<{ list: { n: string }[] }>("hub/moves.json")).toMatchObject({ list: [{ n: "Mikyx" }] });

    vi.resetModules();
    delete files["/moves-live.json"];
    const mod2 = await import("../stats");
    expect(await mod2.loadLiveMoves<{ list: { n: string }[] }>("hub/moves.json")).toMatchObject({ list: [{ n: "SanSan" }] });
  });
});
