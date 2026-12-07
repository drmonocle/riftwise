import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Match } from "../types";
import type { HubEvent, HubRatings } from "../hub/types";
import type { HubIndex } from "../hub/data";

const TEAMS: [string, string, string, string, string][] = [
  ["top-esports", "Top Esports", "TES", "LPL", "https://img/tes.png"],
  ["invictus-gaming", "Invictus Gaming", "IG", "LPL", "https://img/ig.png"],
  ["t1", "T1", "T1", "LCK", "https://img/t1.png"],
  ["bilibili-gaming", "Bilibili Gaming", "BLG", "LPL", "https://img/blg.png"],
  ["lyon-2024-american-team", "LYON", "LYON", "LCS", "https://img/lyon.png"],
  ["gen-g", "Gen.G", "GEN", "LCK", "https://img/gen.png"],
  ["dplus-kia", "Dplus KIA", "DK", "LCK", "https://img/dk.png"],
  ["karmine-corp", "Karmine Corp", "KC", "LEC", "https://img/kc.png"],
  ["los-grandes", "LOS", "LOS", "CBLOL", "https://img/los.png"],
  ["g2-esports", "G2 Esports", "G2", "LEC", "https://img/g2.png"],
  ["team-liquid", "Team Liquid Alienware", "TLAW", "LCS", "https://img/tlaw.png"],
  ["ctbc-flying-oyster", "CTBC Flying Oyster", "CFO", "LCP", "https://img/cfo.png"],
  ["movistar-koi", "Movistar KOI", "MKOI", "LEC", "https://img/mkoi.png"],
  ["hanwha-life-esports", "Hanwha Life Esports", "HLE", "LCK", "https://img/hle.png"],
  ["anyones-legend", "Anyone's Legend", "AL", "LPL", "https://img/al.png"],
  ["team-secret-whales", "Team Secret Whales", "TSW", "LCP", "https://img/tsw.png"],
];

const mockIndex: HubIndex = {
  teams: TEAMS.map(([u, n, c, lg]) => [n, u, 200, "2026", "", c, lg]),
  players: [],
  events: [],
  champs: [],
};

const mockRatings: HubRatings = {
  asof: "2026-10-20",
  games: 1000,
  teams: TEAMS.map(([u, n, c, lg], i) => [u, n, c, lg, lg.toLowerCase(), 1850 - i * 20, 0, 100, "2026-10-20", 1]),
  leagues: [],
  test: {
    from: "2026-01-01",
    all: { n: 100, acc: 0.65 },
    intl: { n: 20, acc: 0.65 },
    settled: { n: 80, acc: 0.65 },
    calibration: [],
  },
};

let mockEvent: HubEvent | null = null;

vi.mock("../hub/data", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../hub/data")>();
  return {
    ...actual,
    loadHubIndexQuick: vi.fn(async () => mockIndex),
    loadRatings: vi.fn(async () => mockRatings),
    loadHubEvent: vi.fn(async () => {
      if (!mockEvent) throw new Error("not built yet");
      return mockEvent;
    }),
  };
});

import { swissNow } from "../hub/swissNow";

function mkMatch(
  id: string,
  aIdx: number,
  bIdx: number,
  winner: 0 | 1 | 2,
  date: string,
  blockName = "Swiss",
): Match {
  const a = TEAMS[aIdx];
  const b = TEAMS[bIdx];
  return {
    matchId: id,
    leagueName: "Worlds",
    leagueSlug: "worlds",
    blockName,
    startTimeUtc: date,
    state: winner ? "completed" : "unstarted",
    bestOf: 1,
    team1Code: a[2],
    team1Name: a[1],
    team1Image: a[4],
    team1Score: winner === 1 ? 1 : 0,
    team2Code: b[2],
    team2Name: b[1],
    team2Image: b[4],
    team2Score: winner === 2 ? 1 : 0,
    games: [],
  };
}

function buildRound1And2(): Match[] {
  const out: Match[] = [];
  // Round 1 (8 games): 0..7 beat 8..15
  for (let i = 0; i < 8; i++) {
    out.push(mkMatch(`r1-${i}`, i, i + 8, 1, `2026-10-16T1${i}:00:00Z`));
  }
  // Round 2 (8 games): 0..3 beat 4..7, 8..11 beat 12..15
  for (let i = 0; i < 4; i++) {
    out.push(mkMatch(`r2w-${i}`, i, i + 4, 1, `2026-10-18T1${i}:00:00Z`));
    out.push(mkMatch(`r2l-${i}`, i + 8, i + 12, 1, `2026-10-18T2${i}:00:00Z`));
  }
  return out;
}

describe("swissNow", () => {
  beforeEach(() => {
    mockEvent = null;
  });

  it("returns null once Worlds knockouts have started or finished (even when early Swiss games scrolled off)", async () => {
    const truncatedSwiss = buildRound1And2().slice(5);
    // Add Round 3/4/5 matches so all 16 teams appear, plus completed Quarterfinals
    for (let i = 0; i < 8; i++) {
      truncatedSwiss.push(mkMatch(`r3-${i}`, i, 15 - i, 1, `2026-10-23T1${i}:00:00Z`));
    }
    truncatedSwiss.push(mkMatch("qf-1", 0, 1, 1, "2026-10-30T18:00:00Z", "Quarterfinals"));
    const now = Date.parse("2026-12-07T17:00:00Z");
    expect(await swissNow(truncatedSwiss, "worlds", "2026", now)).toBeNull();
  });

  it("returns null when all Swiss matches are completed and older than 7 days", async () => {
    const schedule = buildRound1And2();
    const staleNow = Date.parse("2026-10-26T12:00:00Z"); // 8 days after Oct 18
    expect(await swissNow(schedule, "worlds", "2026", staleNow)).toBeNull();
  });

  it("returns null when early Swiss rounds scrolled off leaving inconsistent active records", async () => {
    // Drop 5 Round-1 games, keep later rounds up to round 5 with an unstarted match, and no catalog event
    const schedule = [
      ...buildRound1And2().slice(5),
      mkMatch("r3-0", 0, 1, 1, "2026-10-20T12:00:00Z"),
      mkMatch("r4-0", 0, 2, 1, "2026-10-22T12:00:00Z"),
      mkMatch("r5-0", 4, 8, 1, "2026-10-24T12:00:00Z"),
      mkMatch("r5-1", 5, 9, 0, "2026-10-24T15:00:00Z"),
    ];
    const now = Date.parse("2026-10-24T13:00:00Z");
    expect(await swissNow(schedule, "worlds", "2026", now)).toBeNull();
  });

  it("returns valid 16-team standings with canonical hub slugs and logos during an active Swiss stage", async () => {
    const schedule = buildRound1And2();
    // 2 days after Round 2 (between rounds, within 7 days)
    const activeNow = Date.parse("2026-10-20T12:00:00Z");
    const res = await swissNow(schedule, "worlds", "2026", activeNow);
    expect(res).not.toBeNull();
    expect(res!.played).toBe(16);
    expect(res!.total).toBe(33);
    expect(res!.rows).toHaveLength(16);
    const tlRow = res!.rows.find((r) => r.code === "TLAW");
    expect(tlRow).toBeDefined();
    expect(tlRow!.u).toBe("team-liquid");
    expect(tlRow!.img).toBe("https://img/tlaw.png");
    expect(tlRow!.w + tlRow!.l).toBe(2);
  });
});
