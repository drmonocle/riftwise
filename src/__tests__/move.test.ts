import { describe, it, expect, beforeEach, vi } from "vitest";
import { importMovedSettings, autoMove, movedHere, MOVE_KEYS } from "../move";
import { buildMovesLeagueOptions, buildMovesParamQuery, hasActiveMovesFilter, movesPageTitle, movesSearchFromParams, movesTabCount } from "../components/hub/RosterMoves";
import { cleanInitialHomeSearch, pickSpotlightExpiring, pickSpotlightMoves } from "../components/hub/HubHome";
import { mergeTeamLiveStarters, shouldShowCurrentStarters, teamRosterBuilderQuery } from "../components/hub/TeamPage";
import { isPlayerClubSigned, playerLastGameDate, resolvePlayerLiveClub } from "../components/hub/PlayerPage";
import { isContractExpiringSoon, isContractInExpiringWindow } from "../components/hub/ui";

// What lolworlds.com/riftwise/move.html puts after #import= (base64url of the UTF-8 JSON)
const pack = (o: Record<string, string>) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(o))))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

function storage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
  };
}

let replaced: string | null;
let went: string | null;
function at(url: string, ua = "Mozilla/5.0 Chrome/140") {
  const u = new URL(url);
  replaced = null;
  went = null;
  vi.stubGlobal("window", {
    location: { hostname: u.hostname, hash: u.hash, pathname: u.pathname, search: u.search, replace: (to: string) => (went = to) },
    history: { replaceState: (_s: unknown, _t: string, to: string) => (replaced = to) },
  });
  vi.stubGlobal("navigator", { userAgent: ua, webdriver: false });
}

describe("settings come over from lolworlds.com/riftwise by themselves", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", storage());
    vi.stubGlobal("sessionStorage", storage());
  });

  it("a first visit goes to fetch them, keeping the page it was on", () => {
    at("https://riftwise.gg/team/t1?p=y2026#match/123");
    expect(autoMove()).toBe(true);
    expect(went).toBe("https://lolworlds.com/riftwise/move.html?to=" + encodeURIComponent("/team/t1?p=y2026#match/123"));
    // only once per browser
    expect(autoMove()).toBe(false);
  });

  it("saves what came back, sign-in included, and puts the address back", () => {
    const settings = JSON.stringify({ followedTeams: ["T1", "GEN"], language: "ko", theme: "classic" });
    at("https://riftwise.gg/team/t1#import=" + pack({ riftwatch_settings: settings, riftwatch_sync_token: "tok", other: "x" }) + "&h=" + encodeURIComponent("#match/123"));
    importMovedSettings();
    expect(localStorage.getItem("riftwatch_settings")).toBe(settings);
    expect(localStorage.getItem("riftwatch_sync_token")).toBe("tok");
    expect(localStorage.getItem("other")).toBeNull();
    expect(replaced).toBe("/team/t1#match/123");
    expect(movedHere()).toBe(true);
    expect(autoMove()).toBe(false);
  });

  it("nothing saved there: no note, and no second trip", () => {
    at("https://riftwise.gg/#import=none&h=");
    importMovedSettings();
    expect(replaced).toBe("/");
    expect(movedHere()).toBe(false);
    expect(autoMove()).toBe(false);
  });

  it("leaves search engines, other addresses and set-up browsers alone", () => {
    at("https://riftwise.gg/team/t1", "Mozilla/5.0 (compatible; Googlebot/2.1)");
    expect(autoMove()).toBe(false);
    at("http://localhost:4174/");
    expect(autoMove()).toBe(false);
    at("https://riftwise.gg/");
    localStorage.setItem("riftwatch_settings", "{}");
    expect(autoMove()).toBe(false);
    expect(went).toBeNull();
  });

  it("ignores a broken address", () => {
    at("https://riftwise.gg/#import=%%%");
    importMovedSettings();
    expect(localStorage.getItem("riftwatch_settings")).toBeNull();
    expect(MOVE_KEYS).toContain("riftwatch_sync_token");
  });
});

describe("isContractExpiringSoon", () => {
  it("flags current-year and within-90-day contracts across year boundary", () => {
    const nov30 = Date.UTC(2026, 10, 30);
    expect(isContractExpiringSoon("2026-12-15", nov30)).toBe(true);
    expect(isContractExpiringSoon("2027-01-11", nov30)).toBe(true);
    expect(isContractExpiringSoon("2027-11-19", nov30)).toBe(false);
    expect(isContractExpiringSoon("", nov30)).toBe(false);
    expect(isContractExpiringSoon(null, nov30)).toBe(false);
  });
});

describe("isContractInExpiringWindow", () => {
  it("matches contracts ending in the current or next calendar year without dead-end future links", () => {
    const dec1 = Date.UTC(2026, 11, 1);
    expect(isContractInExpiringWindow("2026-12-15", dec1)).toBe(true);
    expect(isContractInExpiringWindow("2027-11-19", dec1)).toBe(true);
    expect(isContractInExpiringWindow("2028-11-20", dec1)).toBe(false);
    expect(isContractInExpiringWindow("2029-11-19", dec1)).toBe(false);
    expect(isContractInExpiringWindow("2026-11-20", dec1)).toBe(false);
    expect(isContractInExpiringWindow("", dec1)).toBe(false);
  });
});

describe("buildMovesParamQuery", () => {
  it("preserves unsaved search input when switching tabs or filters and clears legacy team/player params", () => {
    expect(buildMovesParamQuery("", "tab", "contracts", "  T1 ")).toBe("q=T1&tab=contracts");
    expect(buildMovesParamQuery("q=G2&role=Mid", "role", null, "G2")).toBe("q=G2");
    expect(buildMovesParamQuery("tab=contracts&q=old", "tab", null, "")).toBe("");
    expect(buildMovesParamQuery("tab=contracts", "q", "Caps", "Caps")).toBe("tab=contracts&q=Caps");
    expect(buildMovesParamQuery("team=t1&role=Mid", "q", null, "")).toBe("role=Mid");
    expect(buildMovesParamQuery("team=t1", "role", "Mid", "")).toBe("role=Mid");
    expect(buildMovesParamQuery("tab=contracts&year=2027&q=T1", "tab", null, "T1")).toBe("q=T1");
  });
});

describe("movesSearchFromParams & buildMovesLeagueOptions", () => {
  it("accepts deep-link query aliases and keeps active league selected across tabs", () => {
    expect(movesSearchFromParams(new URLSearchParams("team=t1"))).toBe("t1");
    expect(movesSearchFromParams(new URLSearchParams("player=faker"))).toBe("faker");
    expect(movesSearchFromParams(new URLSearchParams("q=caps&team=g2"))).toBe("caps");

    const names = new Map([
      ["lol-champions-korea", "LCK"],
      ["lol-emea-championship", "LEC"],
    ]);
    expect(buildMovesLeagueOptions([{ lu: "lol-champions-korea" }], names, "lol-emea-championship")).toEqual([
      ["lol-champions-korea", "LCK"],
      ["lol-emea-championship", "LEC"],
    ]);
  });
});

describe("movesTabCount", () => {
  it("shows filtered counts when a filter or search is active and totals otherwise", () => {
    expect(movesTabCount(4, 1000, true)).toBe(4);
    expect(movesTabCount(0, 101, true)).toBe(0);
    expect(movesTabCount(40, 1000, false)).toBe(1000);
  });
});

describe("movesPageTitle", () => {
  it("uses tab-specific titles for transfers vs expiring contracts", () => {
    expect(movesPageTitle("moves")).toBe("Roster moves");
    expect(movesPageTitle("contracts")).toBe("Expiring contracts");
  });
});

describe("hasActiveMovesFilter", () => {
  it("ignores contract expiry year on the transfers tab", () => {
    expect(hasActiveMovesFilter("moves", { year: "2027" })).toBe(false);
    expect(hasActiveMovesFilter("contracts", { year: "2027" })).toBe(true);
    expect(hasActiveMovesFilter("moves", { q: "  ", scope: "top" })).toBe(false);
    expect(hasActiveMovesFilter("moves", { role: "Mid" })).toBe(true);
    expect(hasActiveMovesFilter("moves", { scope: "all" })).toBe(true);
  });
});

describe("shouldShowCurrentStarters", () => {
  const five: [string, string, string][] = [
    ["Zeus", "zeus", "Top"],
    ["Oner", "oner", "Jungle"],
    ["Faker", "faker", "Mid"],
    ["Peyz", "peyz", "Bot"],
    ["Keria", "keria", "Support"],
  ];
  const latestFive = [{ u: "zeus" }, { u: "oner" }, { u: "faker" }, { u: "peyz" }, { u: "keria" }];

  it("hides when all 5 starters match the latest season roster", () => {
    expect(shouldShowCurrentStarters(five, latestFive)).toBe(false);
    expect(shouldShowCurrentStarters(five, [...latestFive, { u: "smash" }])).toBe(false);
  });

  it("shows when a starter is a new signing or when departures leave open slots", () => {
    expect(shouldShowCurrentStarters(five, [{ u: "doran" }, ...latestFive.slice(1)])).toBe(true);
    expect(shouldShowCurrentStarters(five.slice(0, 3), latestFive)).toBe(true);
    expect(shouldShowCurrentStarters([], latestFive)).toBe(false);
  });
});

describe("teamRosterBuilderQuery", () => {
  it("adds baseline comparison against the played season roster when current starters reflect offseason changes", () => {
    expect(teamRosterBuilderQuery("t1", "2026", true, "2026")).toBe("team=t1&p=y2026&vs=t1&vp=y2026");
    expect(teamRosterBuilderQuery("t1", "2025", true, "2026")).toBe("team=t1&p=y2025");
    expect(teamRosterBuilderQuery("t1", "2026", false, "2026")).toBe("team=t1&p=y2026");
  });
});

describe("isPlayerClubSigned & playerLastGameDate", () => {
  it("detects brand-new club signings and returning players without flagging Academy/Main overlap", () => {
    // Brand-new club
    expect(
      isPlayerClubSigned("Shopify Rebellion", "shopify-rebellion", "2026-10-17", [
        { n: "BNK FEARX", u: "bnk-fearx", from: "2024-06-12", to: "2026-10-17" },
      ]),
    ).toBe(true);
    expect(
      playerLastGameDate("2026-10-17", [{ n: "BNK FEARX", u: "bnk-fearx", to: "2026-10-17" }], true),
    ).toBe("2026-10-17");

    // Returning star (Zeus -> T1 after HLE)
    const zeusTeams = [
      { n: "Hanwha Life Esports", u: "hanwha-life-esports", from: "2025-01-17", to: "2026-10-31" },
      { n: "South Korea (National Team)", u: "south-korea-national-team", from: "2023-09-25", to: "2026-10-02" },
      { n: "T1", u: "t1", from: "2021-02-03", to: "2024-11-02" },
    ];
    expect(isPlayerClubSigned("T1", "t1", "2024-11-02", zeusTeams)).toBe(true);
    expect(playerLastGameDate("2024-11-02", zeusTeams, true)).toBe("2026-10-31");

    // Re-signed / continuing player (played most recently for same club, even with earlier Academy overlap)
    expect(
      isPlayerClubSigned("T1", "t1", "2026-08-10", [
        { n: "T1", u: "t1", from: "2025-01-10", to: "2026-08-10" },
        { n: "T1 Esports Academy", u: "t1-esports-academy", from: "2025-01-05", to: "2026-08-12" },
      ]),
    ).toBe(false);
    expect(isPlayerClubSigned(undefined, null, null, [])).toBe(false);
  });
});

describe("mergeTeamLiveStarters & resolvePlayerLiveClub", () => {
  const moves = [
    { d: "2026-12-04", n: "Haetae", u: "haetae", r: "Top", from: { n: "T1 Esports Academy", u: "t1-ea", to: "2026-10-10" }, to: { n: "Kiwoom DRX", u: "kiwoom-drx", g: 0 }, g: 50, lu: "lol-champions-korea" },
    { d: "2026-12-04", n: "Duro", u: "duro", r: "Support", from: { n: "Gen.G", u: "geng", to: "2026-11-01" }, to: { n: "Kiwoom DRX", u: "kiwoom-drx", g: 0 }, g: 200, lu: "lol-champions-korea" },
    { d: "2026-12-03", n: "OldPlayer", u: "old-player", r: "Top", from: { n: "Kiwoom DRX", u: "kiwoom-drx", to: "2026-09-01" }, to: { n: "Other", u: "other", g: 0 }, g: 100, lu: null },
    { d: "2026-11-20", n: "Haetae", u: "haetae", r: "Top", from: { n: "Old", u: "old", to: "2026-08-01" }, to: { n: "Other", u: "other", g: 0 }, g: 50, lu: null },
  ];

  it("populates empty team starters and replaces departed slots from moves-live", () => {
    const emptyRes = mergeTeamLiveStarters("kiwoom-drx", undefined, moves);
    expect(emptyRes.starters).toEqual([
      ["Haetae", "haetae", "Top"],
      ["Duro", "duro", "Support"],
    ]);
    expect([...emptyRes.liveSigned]).toEqual(["haetae", "duro"]);
    expect(shouldShowCurrentStarters(emptyRes.starters, [{ u: "old-player" }], emptyRes.liveSigned)).toBe(true);

    const replaceRes = mergeTeamLiveStarters("kiwoom-drx", [["OldPlayer", "old-player", "Top"]], moves);
    expect(replaceRes.starters).toEqual([
      ["Haetae", "haetae", "Top"],
      ["Duro", "duro", "Support"],
    ]);
  });

  it("updates a player's club from live moves only when newer and unplayed", () => {
    expect(resolvePlayerLiveClub("T1 Esports Academy", "t1-ea", "2026-10-10", "haetae", moves)).toEqual({
      club: "Kiwoom DRX",
      clubU: "kiwoom-drx",
      liveSigned: true,
    });
    expect(resolvePlayerLiveClub("Future Team", "future", "2026-12-10", "haetae", moves)).toEqual({
      club: "Future Team",
      clubU: "future",
      liveSigned: false,
    });
  });

  it("picks spotlight moves using canonical top leagues and prefers live expiring contracts", () => {
    const picked = pickSpotlightMoves(
      [
        { d: "2026-12-05", n: "Baus", u: "baus", r: "Top", from: { n: "Los Ratones", u: "los-ratones", to: "2026-11-01" }, to: { n: "G2 Esports", u: "g2-esports", g: 0 }, g: 40, lu: "lec" },
        ...moves,
      ],
      [],
      new Set(["lol-emea-championship", "lol-champions-korea"]),
    );
    expect(picked.map((m) => m.u)).toEqual(["baus", "haetae", "duro"]);

    const liveExp = [{ n: "Caps", u: "caps", r: "Mid", t: "G2 Esports", tu: "g2-esports", ct: "2027-11-15", g: 1021, gy: 120 }];
    const homeExp = [{ n: "Faker", u: "faker", r: "Mid", t: "T1", tu: "t1", ct: "2026-12-31", g: 1755, gy: 150 }];
    expect(pickSpotlightExpiring(liveExp, homeExp).map((e) => e.u)).toEqual(["caps"]);
    expect(pickSpotlightExpiring([], homeExp).map((e) => e.u)).toEqual(["faker"]);
  });

  it("ignores unsubstituted OpenSearch template placeholders in homepage ?q=", () => {
    expect(cleanInitialHomeSearch("{searchTerms}")).toBe("");
    expect(cleanInitialHomeSearch("  {SearchTerms} ")).toBe("");
    expect(cleanInitialHomeSearch("")).toBe("");
    expect(cleanInitialHomeSearch("  faker  ")).toBe("faker");
  });
});
