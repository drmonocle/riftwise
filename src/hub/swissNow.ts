/**
 * A Swiss stage being played right now (Worlds), from Riot's schedule (plus the stats build's Round 1..N when early
 * matches have rolled off the schedule window): the 16 teams, each one's record so far, and its chance to make the
 * top 8, playing out the rest of the stage and the knockouts with the Worlds picker's simulation (worlds.ts: power
 * ratings for the chances, 3 wins go through, 3 losses go home). Light enough for the Live tab: the team list,
 * ratings, and main event file (when available), no per-team files.
 */
import type { Match } from "../types";
import { normalizeTeamCode } from "../helpers";
import { findHubTeam, loadHubEvent, loadHubIndexQuick, loadRatings, prettySlug, resolveTeamAlias } from "./data";
import { simulate, withLive, type LiveResult, type RealSeries, type WTeam } from "./worlds";

export interface SwissRow {
  u: string;
  code: string;
  name: string;
  img?: string;
  w: number;
  l: number;
  /** share of the simulated runs in which the team made the top 8 */
  adv: number;
}

export interface SwissNow {
  rows: SwissRow[];
  /** series played so far and in the stage (33 for 16 teams: 8 + 8 + 8 + 6 + 3) */
  played: number;
  total: number;
  runs: number;
}

const RUNS = 2000;
const STALE_MS = 7 * 86_400_000;

export async function swissNow(
  schedule: Match[],
  leagueSlug = "worlds",
  year = String(new Date().getFullYear()),
  now = Date.now(),
): Promise<SwissNow | null> {
  const leagueMatches = schedule.filter((m) => m.leagueSlug === leagueSlug && m.startTimeUtc.startsWith(year));
  const swiss = leagueMatches
    .filter((m) => /swiss/i.test(m.blockName))
    .sort((a, b) => a.startTimeUtc.localeCompare(b.startTimeUtc));
  if (!swiss.length) return null;

  // Once knockouts are underway or finished, the Swiss stage is over.
  if (
    leagueMatches.some(
      (m) =>
        /quarter|semi|final|knockout/i.test(m.blockName) &&
        (m.state === "completed" || m.state === "inProgress"),
    )
  ) {
    return null;
  }

  // If no Swiss series are open/scheduled and the most recent one finished over a week ago, don't show stale standings.
  const hasOpen = swiss.some((m) => m.state !== "completed");
  const lastMs = Math.max(...swiss.map((m) => Date.parse(m.startTimeUtc)).filter(Number.isFinite));
  if (!hasOpen && (!Number.isFinite(lastMs) || now - lastMs > STALE_MS)) {
    return null;
  }

  const [index, ratings, mainEv] = await Promise.all([
    loadHubIndexQuick(),
    loadRatings(),
    leagueSlug === "worlds"
      ? loadHubEvent(`worlds-${year}-main-event`)
          .catch(() => loadHubEvent(`worlds-${year}`))
          .catch(() => null)
      : Promise.resolve(null),
  ]);

  const baseReal: RealSeries[] = (mainEv?.stages || [])
    .filter((st) => /^round \d/i.test(st.name || ""))
    .flatMap((st) =>
      (st.series || [])
        .filter((s) => s.au && s.bu)
        .map((s) => ({
          round: Number(/\d+/.exec(st.name || "")?.[0] || 0),
          a: s.au as string,
          b: s.bu as string,
          bo: s.bo || 1,
          w: s.w || 0,
          sa: s.sa,
          sb: s.sb,
          date: s.date,
        })),
    );

  const ratingBySlug = new Map(ratings.teams.map((r) => [r[0], r]));
  const evImgBySlug = new Map((mainEv?.teams || []).filter((t) => t.u && t.img).map((t) => [t.u!, t.img!]));
  const slugOf = (name: string, code: string) =>
    findHubTeam(index, name, code) || resolveTeamAlias(name) || resolveTeamAlias(code) || prettySlug(name || code);

  const teamMap = new Map<string, WTeam>();
  const ensureTeam = (u: string, name?: string | null, code?: string | null, img?: string) => {
    const existing = teamMap.get(u);
    const rr = ratingBySlug.get(u);
    const nextCode = (code || existing?.c || rr?.[2] || u).trim();
    const nextName = (name || existing?.n || rr?.[1] || nextCode).trim();
    teamMap.set(u, {
      u,
      n: nextName,
      c: nextCode,
      r: existing?.r ?? rr?.[5] ?? 1500,
      league: existing?.league || rr?.[3] || "",
      img: img || existing?.img || evImgBySlug.get(u),
    });
  };

  for (const st of mainEv?.stages || []) {
    if (!/^round \d/i.test(st.name || "")) continue;
    for (const s of st.series || []) {
      if (s.au) ensureTeam(s.au, s.a, s.ac);
      if (s.bu) ensureTeam(s.bu, s.b, s.bc);
    }
  }

  const codeToU = new Map<string, string>();
  for (const m of swiss) {
    for (const [code, name, image] of [
      [m.team1Code, m.team1Name, m.team1Image],
      [m.team2Code, m.team2Name, m.team2Image],
    ] as const) {
      if (!code || code.toUpperCase() === "TBD") continue;
      let u = codeToU.get(code);
      if (!u) {
        const candidate = slugOf(name, code);
        const normCode = normalizeTeamCode(code).toLowerCase();
        const normName = (name || "").trim().toLowerCase();
        if (teamMap.has(candidate)) {
          u = candidate;
        } else {
          for (const t of teamMap.values()) {
            if (
              normalizeTeamCode(t.c).toLowerCase() === normCode ||
              (normName && t.n.trim().toLowerCase() === normName)
            ) {
              u = t.u;
              break;
            }
          }
          if (!u) u = candidate;
        }
        codeToU.set(code, u);
      }
      ensureTeam(u, name, code, image);
    }
  }

  const teams = [...teamMap.values()];
  if (teams.length !== 16) return null;

  const live: LiveResult[] = swiss
    .filter((m) => codeToU.has(m.team1Code) && codeToU.has(m.team2Code))
    .map((m) => {
      const done = m.state === "completed" && m.team1Score !== m.team2Score;
      return {
        a: codeToU.get(m.team1Code)!,
        b: codeToU.get(m.team2Code)!,
        w: done ? (m.team1Score > m.team2Score ? 1 : 2) : 0,
        sa: done ? m.team1Score : undefined,
        sb: done ? m.team2Score : undefined,
        bo: m.bestOf || 1,
        block: m.blockName,
        date: m.startTimeUtc,
      };
    });

  const real = withLive(baseReal, live);
  const rec = new Map(teams.map((t) => [t.u, { w: 0, l: 0 }]));
  for (const s of real) {
    if (!s.w) continue;
    const win = rec.get(s.w === 1 ? s.a : s.b);
    const lose = rec.get(s.w === 1 ? s.b : s.a);
    if (win) win.w++;
    if (lose) lose.l++;
  }

  // Completed stage: all 16 teams have reached 3 wins or 3 losses.
  if (teams.every((t) => rec.get(t.u)!.w >= 3 || rec.get(t.u)!.l >= 3)) {
    return null;
  }

  // Truncated schedule guard: if early rounds rolled off and couldn't be backfilled, active teams lag by > 1 round.
  const maxRounds = Math.max(0, ...teams.map((t) => rec.get(t.u)!.w + rec.get(t.u)!.l));
  if (
    teams.some((t) => {
      const r = rec.get(t.u)!;
      return r.w < 3 && r.l < 3 && r.w + r.l < maxRounds - 1;
    })
  ) {
    return null;
  }

  const odds = simulate(teams, real, [], ratings.adjust, RUNS, {}, 7);
  const rows = teams
    .map((t) => ({
      u: t.u,
      code: t.c,
      name: t.n,
      img: t.img,
      w: rec.get(t.u)!.w,
      l: rec.get(t.u)!.l,
      adv: odds[t.u]?.adv ?? 0,
    }))
    .sort((a, b) => b.w - a.w || a.l - b.l || b.adv - a.adv);

  return { rows, played: real.filter((s) => s.w).length, total: 33, runs: RUNS };
}
