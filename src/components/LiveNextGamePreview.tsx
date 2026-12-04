/**
 * Between-games & pre-gold-graph Fearless Draft + Next-Game Potential Picks preview for LiveView / LiveGamePanel.
 * Shows after a game finishes in a Bo3/Bo5 series (and during champion select / loading of the next game until the
 * live gold graph appears):
 *   1. Fearless Draft locks (every champion picked in Games 1..N-1 by both teams, unavailable for the rest of the series)
 *   2. Likely bans for Game N (each team's usual bans + the opponent's top remaining comfort threats)
 *   3. Potential picks by role for Game N (each starter's best remaining season comfort picks + career pocket picks
 *      when Fearless pinches their pool in Game 3, Game 4, or Game 5)
 *   4. 1-click handoff to the interactive Draft Board with all Fearless locks pre-loaded.
 */
import React, { useEffect, useMemo, useState } from "react";
import { Swords, ShieldBan, Lightbulb, Sparkles } from "lucide-react";
import type { Match } from "../types";
import { tl, roleName } from "../i18n";
import { winRate } from "../stats";
import { champName } from "../champions";
import { fetchLiveStart, type LiveParticipantMeta, type LiveWindow } from "../liveGame";
import { champNameById, useDDragon } from "../hub/ddragon";
import { findHubTeam, hasIndexedHubTeam, loadHubIndex, loadHubIndexQuick, prettySlug, resolveChampSlug, resolveLeagueSlug, resolvePlayerSlug, resolveTeamAlias, sameChamp } from "../hub/data";
import { teamRowRef } from "../hub/period";
import { bothOptions } from "./hub/ComparePage";
import { defaultPeriod } from "./hub/PeriodStats";
import { loadSide, type Side } from "./hub/PrepPage";
import { pool, comfort, champOf, buildGameDraftQuery, type Pool } from "./hub/DraftPage";
import { BroadcastCardButton, SectionCard, draftBoardCard } from "./hub/BroadcastCard";
import { ChampIcon, HubLink, PlayerPhoto, TeamLogo } from "./hub/ui";

const teamSlug = (name?: string, code?: string) =>
  (name && resolveTeamAlias(name)) || (code && resolveTeamAlias(code)) || prettySlug(name || code || "");
const playerSlug = (name: string, u?: string | null) => u || resolvePlayerSlug(name) || prettySlug(name);

const ROLE_ORDER = ["top", "jungle", "mid", "bottom", "support"];
const ROLE_LABELS = ["Top", "Jungle", "Mid", "Bot", "Support"];

const playerName = (n: string) => n.replace(/^\S+\s+/, "") || n;

// Module-level caches so polling LiveGamePanel every 15s never re-fetches completed game windows or Hub team sides
const windowCache = new Map<string, Promise<LiveWindow | null>>();
const sideCache = new Map<string, Promise<Side | null>>();

export function getCachedStart(gameId: string): Promise<LiveWindow | null> {
  if (!windowCache.has(gameId)) {
    windowCache.set(
      gameId,
      fetchLiveStart(gameId).catch(() => null),
    );
  }
  return windowCache.get(gameId)!;
}

function getCachedSide(slug: string): Promise<Side | null> {
  if (!sideCache.has(slug)) {
    sideCache.set(
      slug,
      loadSide(slug, true).catch(() => null),
    );
  }
  return sideCache.get(slug)!;
}

export interface EarlierGamePicks {
  number: number;
  blueIsTeam1?: boolean;
  team1: { c: string; player: string; role: string }[];
  team2: { c: string; player: string; role: string }[];
}

export function extractGamePicks(match: Match, win: LiveWindow, number: number): EarlierGamePicks | null {
  const meta = win.gameMetadata;
  if (!meta?.blueTeamMetadata || !meta?.redTeamMetadata) return null;
  const blueIsTeam1 = match.team1Id
    ? meta.blueTeamMetadata.esportsTeamId === match.team1Id
    : (meta.blueTeamMetadata.participantMetadata[0]?.summonerName || "").toUpperCase().startsWith(match.team1Code.toUpperCase() + " ");
  const t1Meta = blueIsTeam1 ? meta.blueTeamMetadata.participantMetadata : meta.redTeamMetadata.participantMetadata;
  const t2Meta = blueIsTeam1 ? meta.redTeamMetadata.participantMetadata : meta.blueTeamMetadata.participantMetadata;
  const mapSide = (list: LiveParticipantMeta[]) =>
    [...list]
      .sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role))
      .map((p) => ({
        c: champNameById(p.championId),
        player: playerName(p.summonerName),
        role: p.role,
      }))
      .filter((x) => !!x.c);
  const team1 = mapSide(t1Meta);
  const team2 = mapSide(t2Meta);
  if (team1.length === 0 && team2.length === 0) return null;
  return { number, blueIsTeam1, team1, team2 };
}

export const LiveNextGamePreview: React.FC<{
  match: Match;
  nextGameNum: number;
  currentWin?: LiveWindow | null;
  currentGameNum?: number;
}> = ({ match, nextGameNum, currentWin, currentGameNum }) => {
  useDDragon();
  const [earlier, setEarlier] = useState<EarlierGamePicks[]>([]);
  const [sides, setSides] = useState<{ a: Side | null; b: Side | null }>({ a: null, b: null });

  // 1. Load Fearless picks from all earlier games (1 .. nextGameNum - 1)
  useEffect(() => {
    let alive = true;
    const prevGames = (match.games || [])
      .filter((g) => g.number < nextGameNum && (g.state === "completed" || g.state === "inProgress" || g.number === currentGameNum))
      .sort((a, b) => a.number - b.number);

    Promise.all(
      prevGames.map(async (g) => {
        const w = g.number === currentGameNum && currentWin ? currentWin : await getCachedStart(g.id);
        return w ? extractGamePicks(match, w, g.number) : null;
      }),
    ).then((list) => {
      if (!alive) return;
      setEarlier(list.filter((x): x is EarlierGamePicks => !!x));
    });
    return () => {
      alive = false;
    };
  }, [match, nextGameNum, currentWin, currentGameNum]);

  // 2. Load both teams' Hub sides for potential picks & bans
  useEffect(() => {
    let alive = true;
    const resolveTeams = async () => {
      try {
        let idx = await loadHubIndexQuick().catch(() => null);
        if (!idx) idx = await loadHubIndex().catch(() => null);
        if (!idx || !alive) return;
        const slugA = findHubTeam(idx, match.team1Name, match.team1Code);
        const slugB = findHubTeam(idx, match.team2Name, match.team2Code);
        const aSlug = hasIndexedHubTeam(idx, slugA) ? slugA : null;
        const bSlug = hasIndexedHubTeam(idx, slugB) ? slugB : null;
        if (!aSlug && !bSlug) return;
        const [a, b] = await Promise.all([
          aSlug ? getCachedSide(aSlug) : Promise.resolve(null),
          bSlug ? getCachedSide(bSlug) : Promise.resolve(null),
        ]);
        if (alive) setSides({ a, b });
      } catch {
        /* ignore */
      }
    };
    resolveTeams();
    return () => {
      alive = false;
    };
  }, [match.team1Name, match.team1Code, match.team2Name, match.team2Code]);

  // Set of all champions locked by Fearless Draft in earlier games of the series
  const fearlessUsed = useMemo(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const g of earlier) {
      for (const p of [...g.team1, ...g.team2]) {
        const key = p.c.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          out.push(p.c);
        }
      }
    }
    return out;
  }, [earlier]);

  const lockedLower = useMemo(() => {
    const s = new Set<string>();
    for (const c of fearlessUsed) {
      s.add(c.toLowerCase());
      s.add(champName(c).toLowerCase());
    }
    return s;
  }, [fearlessUsed]);

  const isLocked = (c: string) =>
    lockedLower.has(c.toLowerCase()) ||
    lockedLower.has(champName(c).toLowerCase()) ||
    fearlessUsed.some((u) => sameChamp(u, c));

  const draftIntel = useMemo(() => {
    if (!sides.a || !sides.b) return null;
    const options = bothOptions(sides.a.games.map(teamRowRef), sides.b.games.map(teamRowRef));
    const period = defaultPeriod(options);
    const poolA = pool(sides.a, period);
    const poolB = pool(sides.b, period);

    const computeBans = (me: Pool, them: Pool) => {
      const candidates = new Map<string, { c: string; score: number; label: string; why: string }>();
      // Opponent's highest-comfort still-open threats
      for (const [c, [g, w]] of them.picks.entries()) {
        if (isLocked(c) || g < 2) continue;
        const who = champOf(c, them);
        const myBans = me.bans.get(c) || 0;
        const sc = comfort(g, w) * (1 + Math.min(w / Math.max(g, 1), 1)) + myBans * 1.5;
        const label = who ? `${who.name} ${who.g}G (${winRate(who.w, who.g)})` : `${g}G (${winRate(w, g)})`;
        const why = [
          who ? `${who.name}: ${who.g}G, ${winRate(who.w, who.g)} WR` : `${g}G, ${winRate(w, g)} WR`,
          myBans > 0 ? tl("you banned it {n} times", { n: myBans }) : "",
        ]
          .filter(Boolean)
          .join(" · ");
        candidates.set(c, { c, score: sc, label, why });
      }
      // This team's own frequent bans that are still open
      for (const [c, cnt] of me.bans.entries()) {
        if (isLocked(c) || cnt < 2 || candidates.has(c)) continue;
        candidates.set(c, {
          c,
          score: cnt * 2.2,
          label: `${cnt}× ${tl("Bans")}`,
          why: tl("you banned it {n} times", { n: cnt }),
        });
      }
      return [...candidates.values()].sort((x, y) => y.score - x.score).slice(0, 5);
    };

    const computeRolePicks = (p: Pool) =>
      ROLE_LABELS.map((roleLabel, roleIdx) => {
        const pl = p.byPlayer.find((x) => x.role === roleIdx);
        if (!pl) return { roleLabel, player: null, u: null, open: [] };
        const seasonOpen = pl.champs
          .filter((x) => x.g > 0 && !isLocked(x.c))
          .sort((a, b) => comfort(b.g, b.w) - comfort(a.g, a.w) || b.g - a.g)
          .slice(0, 3)
          .map((x) => ({
            c: x.c,
            g: x.g,
            w: x.w,
            pocket: false,
          }));
        const needed = Math.max(0, 3 - seasonOpen.length);
        const pocketOpen =
          needed > 0
            ? pl.champs
                .filter((x) => x.g === 0 && x.cg >= 3 && !isLocked(x.c))
                .sort((a, b) => comfort(b.cg, b.cw) - comfort(a.cg, a.cw))
                .slice(0, needed)
                .map((x) => ({
                  c: x.c,
                  g: x.cg,
                  w: x.cw,
                  pocket: true,
                }))
            : [];
        return {
          roleLabel,
          player: pl.name,
          u: pl.u,
          open: [...seasonOpen, ...pocketOpen],
        };
      });

    return {
      period,
      slugA: sides.a.team.u,
      slugB: sides.b.team.u,
      bansA: computeBans(poolA, poolB),
      bansB: computeBans(poolB, poolA),
      rolesA: computeRolePicks(poolA),
      rolesB: computeRolePicks(poolB),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sides.a, sides.b, lockedLower]);

  if (earlier.length === 0 && !draftIntel) return null;

  const currentNextPicks =
    currentGameNum === nextGameNum && currentWin ? extractGamePicks(match, currentWin, nextGameNum) : null;
  const targetGame = (match.games || []).find((g) => g.number === nextGameNum);
  const nextBlueIsTeam1 =
    currentNextPicks?.blueIsTeam1 != null
      ? currentNextPicks.blueIsTeam1
      : targetGame?.blueTeamId && match.team1Id
        ? targetGame.blueTeamId === match.team1Id
        : earlier.length > 0 && earlier[earlier.length - 1].blueIsTeam1 != null
          ? !earlier[earlier.length - 1].blueIsTeam1
          : true;

  const draftQuery = draftIntel
    ? buildGameDraftQuery({
        blueSlug: nextBlueIsTeam1 ? draftIntel.slugA : draftIntel.slugB,
        redSlug: nextBlueIsTeam1 ? draftIntel.slugB : draftIntel.slugA,
        period: draftIntel.period,
        gameNum: nextGameNum,
        current: currentNextPicks
          ? {
              bluePicks: (nextBlueIsTeam1 ? currentNextPicks.team1 : currentNextPicks.team2).map((p) => p.c),
              redPicks: (nextBlueIsTeam1 ? currentNextPicks.team2 : currentNextPicks.team1).map((p) => p.c),
            }
          : null,
        earlier: earlier.map((eg) => {
          const b1 = eg.blueIsTeam1 !== false;
          return {
            blueSlug: b1 ? draftIntel.slugA : draftIntel.slugB,
            redSlug: b1 ? draftIntel.slugB : draftIntel.slugA,
            draft: {
              bluePicks: (b1 ? eg.team1 : eg.team2).map((p) => p.c),
              redPicks: (b1 ? eg.team2 : eg.team1).map((p) => p.c),
            },
          };
        }),
      })
    : "";

  return (
    <div
      data-testid="live-next-game-preview"
      className="mt-3 rounded-lg border border-rw-accent/40 bg-rw-bg/80 p-3 space-y-3 text-xs"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-rw-border/60">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 font-bold uppercase tracking-wider text-[10px] text-rw-accent bg-rw-accent/15 border border-rw-accent/40 px-2 py-0.5 rounded">
            <Sparkles className="w-3 h-3" />
            {tl("Game {n}", { n: nextGameNum })} · {tl("Draft board")}
          </span>
          {fearlessUsed.length > 0 &&
            (draftIntel ? (
              <HubLink
                to={{ kind: "draft", query: draftQuery }}
                className="text-[11px] text-rw-sub hover:text-rw-accent hover:underline font-medium"
                title={tl("Fearless: champions picked in earlier games of the series can't be picked again")}
              >
                {tl("Fearless")} ({fearlessUsed.length})
              </HubLink>
            ) : (
              <span
                className="text-[11px] text-rw-sub font-medium"
                title={tl("Fearless: champions picked in earlier games of the series can't be picked again")}
              >
                {tl("Fearless")} ({fearlessUsed.length})
              </span>
            ))}
        </div>
        {draftIntel && (
          <span className="inline-flex items-center gap-2">
            <SectionCard
              section={`${tl("Game {n}", { n: nextGameNum })} · ${tl("Draft board")}`}
              sub={`${match.team1Code} vs ${match.team2Code}${fearlessUsed.length ? ` · ${tl("Fearless")} (${fearlessUsed.length})` : ""}`}
              name={`${match.team1Code}-vs-${match.team2Code}-game${nextGameNum}-preview`}
              rows={() =>
                ROLE_LABELS.map((rLabel, idx) => {
                  const ra = draftIntel.rolesA[idx];
                  const rb = draftIntel.rolesB[idx];
                  const topA = ra?.open
                    .slice(0, 2)
                    .map((pk) => `${champName(pk.c)} (${pk.g}G)`)
                    .join(", ");
                  const topB = rb?.open
                    .slice(0, 2)
                    .map((pk) => `${champName(pk.c)} (${pk.g}G)`)
                    .join(", ");
                  return {
                    rank: idx + 1,
                    champ: ra?.open[0]?.c || rb?.open[0]?.c,
                    team: match.team1Name || match.team1Code,
                    label: `${roleName(rLabel)}: ${ra?.player || match.team1Code} vs ${rb?.player || match.team2Code}`,
                    sub: `${match.team1Code}: ${topA || "–"} · ${match.team2Code}: ${topB || "–"}`,
                  };
                })
              }
            />
            <HubLink
              to={{ kind: "prep", a: draftIntel.slugA, b: draftIntel.slugB, ...(draftIntel.period !== "all" ? { period: draftIntel.period } : {}) }}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-rw-sub hover:text-rw-accent hover:underline"
            >
              {tl("Match prep")} →
            </HubLink>
            <HubLink
              to={{ kind: "compare", mode: "team", a: draftIntel.slugA, b: draftIntel.slugB, ...(draftIntel.period !== "all" ? { period: draftIntel.period } : {}) }}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-rw-sub hover:text-rw-accent hover:underline"
            >
              {tl("Compare")} →
            </HubLink>
            <HubLink
              to={{
                kind: "finder",
                query: new URLSearchParams({
                  team: draftIntel.slugA,
                  vs: draftIntel.slugB,
                  ...(draftIntel.rolesA[0]?.player ? { player: playerSlug(draftIntel.rolesA[0].player, draftIntel.rolesA[0].u) } : {}),
                  ...(draftIntel.rolesB[0]?.player ? { vsplayer: playerSlug(draftIntel.rolesB[0].player, draftIntel.rolesB[0].u) } : {}),
                  ...(draftIntel.rolesA[0]?.open[0]?.c ? { champ: resolveChampSlug(draftIntel.rolesA[0].open[0].c) } : {}),
                  ...(draftIntel.rolesB[0]?.open[0]?.c ? { vschamp: resolveChampSlug(draftIntel.rolesB[0].open[0].c) } : {}),
                  ...(resolveLeagueSlug(match.leagueSlug || match.leagueName) ? { league: resolveLeagueSlug(match.leagueSlug || match.leagueName) } : {}),
                  ...(draftIntel.period.startsWith("y") ? { year: draftIntel.period.slice(1) } : {}),
                  ...(draftIntel.period.startsWith("e:") ? { event: draftIntel.period.slice(2) } : {}),
                  ...(draftIntel.period.startsWith("p:") ? { patch: draftIntel.period.slice(2) } : {}),
                }).toString(),
              }}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-rw-sub hover:text-rw-accent hover:underline"
            >
              {tl("Game finder")} →
            </HubLink>
            <HubLink
              to={{
                kind: "items",
                query: new URLSearchParams({
                  team: draftIntel.slugA,
                  vs: draftIntel.slugB,
                  ...(draftIntel.rolesA[0]?.player ? { player: playerSlug(draftIntel.rolesA[0].player, draftIntel.rolesA[0].u) } : {}),
                  ...(draftIntel.rolesB[0]?.player ? { vsplayer: playerSlug(draftIntel.rolesB[0].player, draftIntel.rolesB[0].u) } : {}),
                  ...(draftIntel.rolesA[0]?.open[0]?.c ? { champ: resolveChampSlug(draftIntel.rolesA[0].open[0].c) } : {}),
                  ...(draftIntel.rolesB[0]?.open[0]?.c ? { vschamp: resolveChampSlug(draftIntel.rolesB[0].open[0].c) } : {}),
                  ...(resolveLeagueSlug(match.leagueSlug || match.leagueName) ? { league: resolveLeagueSlug(match.leagueSlug || match.leagueName) } : {}),
                  ...(draftIntel.period.startsWith("y") ? { year: draftIntel.period.slice(1) } : {}),
                  ...(draftIntel.period.startsWith("e:") ? { event: draftIntel.period.slice(2) } : {}),
                  ...(draftIntel.period.startsWith("p:") ? { patch: draftIntel.period.slice(2) } : {}),
                }).toString(),
              }}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-rw-sub hover:text-rw-accent hover:underline"
            >
              {tl("Item history")} →
            </HubLink>
            {draftIntel.rolesA[0]?.open[0]?.c && (
              <HubLink
                to={{
                  kind: "counters",
                  query: new URLSearchParams({
                    champ: resolveChampSlug(draftIntel.rolesA[0].open[0].c),
                    ...(draftIntel.rolesB[0]?.open[0]?.c ? { vs: resolveChampSlug(draftIntel.rolesB[0].open[0].c) } : {}),
                    role: ROLE_LABELS[0],
                    team: draftIntel.slugA,
                    vsteam: draftIntel.slugB,
                    ...(draftIntel.rolesA[0]?.player ? { player: playerSlug(draftIntel.rolesA[0].player, draftIntel.rolesA[0].u) } : {}),
                    ...(draftIntel.rolesB[0]?.player ? { vsplayer: playerSlug(draftIntel.rolesB[0].player, draftIntel.rolesB[0].u) } : {}),
                    ...(resolveLeagueSlug(match.leagueSlug || match.leagueName) ? { league: resolveLeagueSlug(match.leagueSlug || match.leagueName) } : {}),
                    ...(draftIntel.period.startsWith("p:")
                      ? { patch: draftIntel.period.slice(2) }
                      : draftIntel.period.startsWith("y") && draftIntel.period.length === 5
                        ? { patch: draftIntel.period, year: draftIntel.period.slice(1) }
                        : draftIntel.period.startsWith("e:")
                          ? { event: draftIntel.period.slice(2) }
                          : {}),
                  }).toString(),
                }}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-rw-sub hover:text-rw-accent hover:underline"
              >
                {tl("Counters")} →
              </HubLink>
            )}
            <HubLink
              to={{
                kind: "rankings",
                query: new URLSearchParams({
                  ...(resolveLeagueSlug(match.leagueSlug || match.leagueName) ? { league: resolveLeagueSlug(match.leagueSlug || match.leagueName) } : {}),
                  q: [
                    draftIntel.slugA,
                    draftIntel.slugB,
                    draftIntel.rolesA[0]?.player ? playerSlug(draftIntel.rolesA[0].player, draftIntel.rolesA[0].u) : "",
                    draftIntel.rolesB[0]?.player ? playerSlug(draftIntel.rolesB[0].player, draftIntel.rolesB[0].u) : "",
                  ]
                    .filter(Boolean)
                    .join(","),
                }).toString(),
              }}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-rw-sub hover:text-rw-accent hover:underline"
            >
              {tl("Power rankings")} →
            </HubLink>
            <HubLink
              to={{
                kind: "tiers",
                query:
                  new URLSearchParams({
                    ...(resolveLeagueSlug(match.leagueSlug || match.leagueName)
                      ? { scope: resolveLeagueSlug(match.leagueSlug || match.leagueName), league: resolveLeagueSlug(match.leagueSlug || match.leagueName) }
                      : {}),
                    ...(draftIntel.period.startsWith("y") && draftIntel.period.length === 5
                      ? { key: draftIntel.period, year: draftIntel.period.slice(1) }
                      : draftIntel.period.startsWith("e:")
                        ? { event: draftIntel.period.slice(2) }
                        : draftIntel.period.startsWith("p:")
                          ? { key: `p${draftIntel.period.slice(2)}`, patch: draftIntel.period.slice(2) }
                          : {}),
                    ...(draftIntel.rolesA[0]?.open[0]?.c || draftIntel.rolesB[0]?.open[0]?.c
                      ? { q: [draftIntel.rolesA[0]?.open[0]?.c, draftIntel.rolesB[0]?.open[0]?.c].filter(Boolean).map((c) => resolveChampSlug(c!)).join(",") }
                      : {}),
                  }).toString() || undefined,
              }}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-rw-sub hover:text-rw-accent hover:underline"
            >
              {tl("Pro tier list")} →
            </HubLink>
            <HubLink
              to={{
                kind: "leaders",
                query:
                  new URLSearchParams({
                    ...(resolveLeagueSlug(match.leagueSlug || match.leagueName) ? { league: resolveLeagueSlug(match.leagueSlug || match.leagueName) } : {}),
                    ...(draftIntel.period.startsWith("y") && draftIntel.period.length === 5
                      ? { year: draftIntel.period.slice(1) }
                      : draftIntel.period.startsWith("e:")
                        ? { event: draftIntel.period.slice(2) }
                        : {}),
                    ...(draftIntel.rolesA[0]?.open[0]?.c ? { champ: resolveChampSlug(draftIntel.rolesA[0].open[0].c) } : {}),
                    q: [
                      draftIntel.slugA,
                      draftIntel.slugB,
                      draftIntel.rolesA[0]?.player ? playerSlug(draftIntel.rolesA[0].player, draftIntel.rolesA[0].u) : "",
                      draftIntel.rolesB[0]?.player ? playerSlug(draftIntel.rolesB[0].player, draftIntel.rolesB[0].u) : "",
                    ]
                      .filter(Boolean)
                      .join(","),
                  }).toString() || undefined,
              }}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-rw-sub hover:text-rw-accent hover:underline"
            >
              {tl("Player leaderboards")} →
            </HubLink>
            <HubLink
              to={{ kind: "draft", query: draftQuery }}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-rw-accent hover:underline"
            >
              <Swords className="w-3.5 h-3.5" />
              {tl("Draft board")} →
            </HubLink>
          </span>
        )}
      </div>

      {/* 1. Fearless Draft Locks from Earlier Games */}
      {earlier.length > 0 && (
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider font-semibold text-rw-sub">
            <ShieldBan className="w-3.5 h-3.5 text-rw-red" />
            <span>
              {tl("Fearless")} · {tl("Used in earlier games:")}
            </span>
          </div>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {earlier.map((g) => {
              const pVal =
                draftIntel?.period && draftIntel.period !== "all"
                  ? draftIntel.period
                  : match.startTimeUtc?.slice(0, 4)
                    ? `y${match.startTimeUtc.slice(0, 4)}`
                    : "";
              const tASlug = draftIntel?.slugA || teamSlug(match.team1Name, match.team1Code);
              const tBSlug = draftIntel?.slugB || teamSlug(match.team2Name, match.team2Code);
              const tAQ = new URLSearchParams({ ...(pVal ? { p: pVal } : {}), ...(tBSlug ? { q: tBSlug } : {}) }).toString();
              const tBQ = new URLSearchParams({ ...(pVal ? { p: pVal } : {}), ...(tASlug ? { q: tASlug } : {}) }).toString();
              return (
              <div
                key={g.number}
                className="flex items-center justify-between gap-2 rounded border border-rw-border/70 bg-rw-surface/70 px-2.5 py-1.5"
              >
                <span className="font-mono text-[10px] font-bold text-rw-muted shrink-0">
                  {tl("Game {n}", { n: g.number })}
                </span>
                <div className="flex flex-wrap items-center justify-end gap-2 min-w-0">
                  <span className="inline-flex items-center gap-1">
                    <HubLink
                      to={{ kind: "team", slug: tASlug, ...(tAQ ? { query: tAQ } : {}) }}
                      className="inline-flex items-center gap-1 text-[10px] font-bold text-rw-side-a hover:underline"
                    >
                      <TeamLogo name={match.team1Name} code={match.team1Code} src={match.team1Image} size={14} className="shrink-0" />
                      <span>{match.team1Code}</span>
                    </HubLink>
                    {g.team1.map((p, pIdx) => {
                      const rIdx = ROLE_ORDER.indexOf(p.role);
                      const oppP = g.team2[pIdx]?.player ? playerSlug(g.team2[pIdx].player) : "";
                      const qList = [tBSlug, oppP].filter(Boolean).join(",");
                      const cQ = new URLSearchParams({
                        ...(pVal ? { p: pVal } : {}),
                        ...(tASlug ? { team: tASlug } : {}),
                        ...(p.player ? { player: playerSlug(p.player) } : {}),
                        ...(rIdx >= 0 ? { role: ROLE_LABELS[rIdx] } : {}),
                        ...(qList ? { q: qList } : {}),
                      }).toString();
                      return (
                        <HubLink
                          key={p.c}
                          to={{ kind: "champ", slug: resolveChampSlug(p.c), ...(cQ ? { query: cQ } : {}) }}
                          title={`${champName(p.c)} (${p.player})`}
                          className="opacity-75 grayscale-[35%] hover:opacity-100 hover:grayscale-0 transition-all"
                        >
                          <ChampIcon name={p.c} size={18} />
                        </HubLink>
                      );
                    })}
                  </span>
                  <span className="text-rw-border">·</span>
                  <span className="inline-flex items-center gap-1">
                    <HubLink
                      to={{ kind: "team", slug: tBSlug, ...(tBQ ? { query: tBQ } : {}) }}
                      className="inline-flex items-center gap-1 text-[10px] font-bold text-rw-side-b hover:underline"
                    >
                      <TeamLogo name={match.team2Name} code={match.team2Code} src={match.team2Image} size={14} className="shrink-0" />
                      <span>{match.team2Code}</span>
                    </HubLink>
                    {g.team2.map((p, pIdx) => {
                      const rIdx = ROLE_ORDER.indexOf(p.role);
                      const oppP = g.team1[pIdx]?.player ? playerSlug(g.team1[pIdx].player) : "";
                      const qList = [tASlug, oppP].filter(Boolean).join(",");
                      const cQ = new URLSearchParams({
                        ...(pVal ? { p: pVal } : {}),
                        ...(tBSlug ? { team: tBSlug } : {}),
                        ...(p.player ? { player: playerSlug(p.player) } : {}),
                        ...(rIdx >= 0 ? { role: ROLE_LABELS[rIdx] } : {}),
                        ...(qList ? { q: qList } : {}),
                      }).toString();
                      return (
                        <HubLink
                          key={p.c}
                          to={{ kind: "champ", slug: resolveChampSlug(p.c), ...(cQ ? { query: cQ } : {}) }}
                          title={`${champName(p.c)} (${p.player})`}
                          className="opacity-75 grayscale-[35%] hover:opacity-100 hover:grayscale-0 transition-all"
                        >
                          <ChampIcon name={p.c} size={18} />
                        </HubLink>
                      );
                    })}
                  </span>
                </div>
              </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 2. Likely Bans & Priority Threats for Next Game */}
      {draftIntel && (draftIntel.bansA.length > 0 || draftIntel.bansB.length > 0) && (
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider font-semibold text-rw-sub">
            <Lightbulb className="w-3.5 h-3.5 text-rw-accent" />
            <span>
              {tl("Threats to ban")} · {tl("Their usual bans")}
            </span>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {[
              { name: match.team1Name, code: match.team1Code, img: match.team1Image, slug: draftIntel.slugA, oppSlug: draftIntel.slugB, bans: draftIntel.bansA, tone: "text-rw-side-a" },
              { name: match.team2Name, code: match.team2Code, img: match.team2Image, slug: draftIntel.slugB, oppSlug: draftIntel.slugA, bans: draftIntel.bansB, tone: "text-rw-side-b" },
            ].map((side) => (
              <div key={side.code} className="rounded border border-rw-border/70 bg-rw-surface/60 px-2.5 py-1.5 space-y-1">
                <div className="text-[10px] font-bold flex items-center justify-between">
                  <span className={`inline-flex items-center gap-1.5 ${side.tone}`}>
                    <HubLink
                      to={{
                        kind: "team",
                        slug: side.slug,
                        query: new URLSearchParams({
                          ...(draftIntel.period !== "all" ? { p: draftIntel.period } : {}),
                          ...(side.oppSlug ? { q: side.oppSlug } : {}),
                        }).toString() || undefined,
                      }}
                      className="inline-flex items-center gap-1.5 hover:underline"
                    >
                      <TeamLogo name={side.name} code={side.code} src={side.img} size={14} className="shrink-0" />
                      <span>{side.code}</span>
                    </HubLink>
                    <span>· {tl("Threats to ban")}</span>
                  </span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {side.bans.map((b) => (
                    <HubLink
                      key={b.c}
                      to={{
                        kind: "team",
                        slug: side.slug,
                        tab: "champions",
                        query: new URLSearchParams({
                          champ: resolveChampSlug(b.c),
                          ...(side.oppSlug ? { q: side.oppSlug } : {}),
                          ...(draftIntel.period !== "all" ? { p: draftIntel.period } : {}),
                        }).toString(),
                      }}
                      title={b.why}
                      className="inline-flex items-center gap-1 rounded border border-rw-border bg-rw-bg px-1.5 py-0.5 text-[10px] hover:border-rw-accent"
                    >
                      <ChampIcon name={b.c} size={15} />
                      <span className="font-medium text-rw-text">{champName(b.c)}</span>
                      <span className="text-rw-muted tabular-nums">{b.label}</span>
                    </HubLink>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 3. Potential Picks by Role (Open Comfort Pools + Pocket Picks) */}
      {draftIntel && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[10px] uppercase tracking-wider font-semibold text-rw-sub">
            <span>
              {tl("Comfort picks")} · {tl("Most picked, still open")}
            </span>
            <span className="text-[9px] font-normal normal-case text-rw-muted">
              {tl("pocket pick")}
            </span>
          </div>
          <div className="divide-y divide-rw-border/50 rounded border border-rw-border/70 bg-rw-surface/60 px-2.5 py-1">
            {ROLE_LABELS.map((rLabel, idx) => {
              const ra = draftIntel.rolesA[idx];
              const rb = draftIntel.rolesB[idx];
              if (!ra && !rb) return null;
              const renderPicks = (
                row: typeof ra,
                oppRow: typeof rb,
                tSlug: string,
                oppTSlug: string,
                teamName: string,
                alignRight: boolean,
              ) => {
                const oppPSlug = oppRow?.player ? playerSlug(oppRow.player, oppRow.u) : "";
                return (
                <div className={`flex flex-wrap items-center gap-1 min-w-0 ${alignRight ? "justify-end" : ""}`}>
                  {row.player && (
                    <HubLink
                      to={{
                        kind: "player",
                        slug: playerSlug(row.player, row.u),
                        tab: "champions",
                        query: new URLSearchParams({
                          ...(draftIntel.period !== "all" ? { p: draftIntel.period } : {}),
                          ...(tSlug ? { team: tSlug } : {}),
                          role: rLabel,
                          ...(oppPSlug ? { q: oppPSlug } : {}),
                        }).toString() || undefined,
                      }}
                      className={`inline-flex items-center gap-1 font-semibold text-rw-text hover:text-rw-accent text-[11px] shrink-0 ${alignRight ? "order-last ml-1 flex-row-reverse" : "mr-1"}`}
                    >
                      <PlayerPhoto name={row.player} team={teamName} slug={playerSlug(row.player, row.u)} size={16} linkFallback={false} />
                      <span>{row.player}</span>
                    </HubLink>
                  )}
                  {row.open.map((pk) => {
                    const wrPct = pk.g > 0 ? Math.round((pk.w / pk.g) * 100) : 0;
                    const pkQ = new URLSearchParams({
                      champ: resolveChampSlug(pk.c),
                      ...(!pk.pocket && draftIntel.period !== "all" ? { p: draftIntel.period } : {}),
                      ...(row.player || row.u
                        ? {
                            ...(tSlug ? { team: tSlug } : {}),
                            role: rLabel,
                            ...(oppPSlug ? { q: oppPSlug } : {}),
                          }
                        : {
                            ...(oppTSlug ? { q: oppTSlug } : {}),
                          }),
                    }).toString();
                    return (
                      <HubLink
                        key={pk.c}
                        to={
                          row.player || row.u
                            ? { kind: "player", slug: playerSlug(row.player, row.u), tab: "champions", query: pkQ }
                            : { kind: "team", slug: tSlug, tab: "champions", query: pkQ }
                        }
                        title={
                          pk.pocket
                            ? `${champName(pk.c)} · ${tl("pocket pick")} (${pk.g}G · ${winRate(pk.w, pk.g)})`
                            : `${champName(pk.c)} (${pk.g}G · ${winRate(pk.w, pk.g)})`
                        }
                        className={`relative overflow-hidden inline-flex items-center gap-1 rounded border px-1 py-0.5 text-[10px] hover:border-rw-accent ${
                          pk.pocket ? "border-dashed border-rw-border/80 bg-rw-bg/50" : "border-rw-border bg-rw-bg"
                        }`}
                      >
                        <ChampIcon name={pk.c} size={15} />
                        <span className="text-rw-text hidden sm:inline">{champName(pk.c)}</span>
                        <span className="tabular-nums text-[9px]">
                          <span className="text-rw-muted">{pk.g}G </span>
                          <span className={pk.w * 2 >= pk.g ? "text-rw-teal font-semibold" : "text-rw-muted"}>{winRate(pk.w, pk.g)}</span>
                        </span>
                        {pk.g > 0 && (
                          <span className="absolute inset-x-0 bottom-0 h-[1.5px] bg-rw-border/60" aria-hidden="true">
                            <span
                              className={`block h-full ${pk.w * 2 >= pk.g ? "bg-rw-teal/80" : "bg-rw-rose/70"}`}
                              style={{ width: `${Math.max(6, Math.min(100, wrPct))}%` }}
                            />
                          </span>
                        )}
                      </HubLink>
                    );
                  })}
                </div>
                );
              };
              return (
                <div key={rLabel} className="py-1.5 grid grid-cols-[1fr_auto_1fr] items-center gap-2">
                  {renderPicks(ra, rb, draftIntel.slugA, draftIntel.slugB, match.team1Name, false)}
                  <span className="flex flex-col items-center justify-center w-12 shrink-0 leading-tight">
                    {ra?.player && rb?.player ? (
                      <HubLink
                        to={{
                          kind: "compare",
                          mode: "player",
                          a: playerSlug(ra.player, ra.u),
                          b: playerSlug(rb.player, rb.u),
                          ...(draftIntel.period !== "all" ? { period: draftIntel.period } : {}),
                        }}
                        className="text-[9px] uppercase font-mono text-rw-muted hover:text-rw-accent hover:underline text-center"
                        title={tl("Compare {a} and {b}", { a: ra.player, b: rb.player })}
                      >
                        {roleName(rLabel)}
                      </HubLink>
                    ) : (
                      <span className="text-[9px] uppercase font-mono text-rw-muted text-center">
                        {roleName(rLabel)}
                      </span>
                    )}
                    {ra?.open[0]?.c && rb?.open[0]?.c && (
                      <HubLink
                        to={{
                          kind: "counters",
                          query: new URLSearchParams({
                            champ: resolveChampSlug(ra.open[0].c),
                            vs: resolveChampSlug(rb.open[0].c),
                            role: rLabel,
                            team: draftIntel.slugA,
                            vsteam: draftIntel.slugB,
                            ...(ra.player ? { player: playerSlug(ra.player, ra.u) } : {}),
                            ...(rb.player ? { vsplayer: playerSlug(rb.player, rb.u) } : {}),
                            ...(resolveLeagueSlug(match.leagueSlug || match.leagueName) ? { league: resolveLeagueSlug(match.leagueSlug || match.leagueName) } : {}),
                            ...(draftIntel.period.startsWith("p:")
                              ? { patch: draftIntel.period.slice(2) }
                              : draftIntel.period.startsWith("y") && draftIntel.period.length === 5
                                ? { patch: draftIntel.period, year: draftIntel.period.slice(1) }
                                : draftIntel.period.startsWith("e:")
                                  ? { event: draftIntel.period.slice(2) }
                                  : {}),
                          }).toString(),
                        }}
                        className="text-[8px] text-rw-sub hover:text-rw-accent hover:underline text-center"
                        title={tl("Counters")}
                      >
                        {tl("Counters")}
                      </HubLink>
                    )}
                  </span>
                  {renderPicks(rb, ra, draftIntel.slugB, draftIntel.slugA, match.team2Name, true)}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

/** Direct "Draft board" link for a specific live or completed game (`gameNum`) in `LiveGamePanel`, loading that game's picks + earlier Fearless history. */
export const LiveGameDraftLink: React.FC<{ match: Match; gameNum: number; win: LiveWindow }> = ({ match, gameNum, win }) => {
  useDDragon();
  const [slugs, setSlugs] = useState<{ a: string; b: string } | null>(null);
  const [earlier, setEarlier] = useState<EarlierGamePicks[]>([]);

  useEffect(() => {
    let alive = true;
    const resolve = async () => {
      try {
        let idx = await loadHubIndexQuick().catch(() => null);
        if (!idx) idx = await loadHubIndex().catch(() => null);
        if (!idx || !alive) return;
        const a = findHubTeam(idx, match.team1Name, match.team1Code);
        const b = findHubTeam(idx, match.team2Name, match.team2Code);
        if (a && b && alive) setSlugs({ a, b });
      } catch {
        /* ignore */
      }
    };
    resolve();
    return () => {
      alive = false;
    };
  }, [match.team1Name, match.team1Code, match.team2Name, match.team2Code]);

  useEffect(() => {
    let alive = true;
    const prevGames = (match.games || [])
      .filter((g) => g.number < gameNum && (g.state === "completed" || g.state === "inProgress"))
      .sort((a, b) => a.number - b.number);
    if (!prevGames.length) {
      setEarlier([]);
      return;
    }
    Promise.all(
      prevGames.map(async (g) => {
        const w = await getCachedStart(g.id);
        return w ? extractGamePicks(match, w, g.number) : null;
      }),
    ).then((list) => {
      if (alive) setEarlier(list.filter((x): x is EarlierGamePicks => !!x));
    });
    return () => {
      alive = false;
    };
  }, [match, gameNum]);

  const cur = extractGamePicks(match, win, gameNum);
  if (!slugs && (!cur || (cur.team1.length === 0 && cur.team2.length === 0))) return null;
  const blueIsTeam1 = cur?.blueIsTeam1 !== false;
  const query = slugs
    ? buildGameDraftQuery({
        blueSlug: blueIsTeam1 ? slugs.a : slugs.b,
        redSlug: blueIsTeam1 ? slugs.b : slugs.a,
        period: match.startTimeUtc?.slice(0, 4) ? `y${match.startTimeUtc.slice(0, 4)}` : undefined,
        gameNum,
        current: cur
          ? {
              bluePicks: (blueIsTeam1 ? cur.team1 : cur.team2).map((p) => p.c),
              redPicks: (blueIsTeam1 ? cur.team2 : cur.team1).map((p) => p.c),
            }
          : null,
        earlier: earlier.map((eg) => {
          const b1 = eg.blueIsTeam1 !== false;
          return {
            blueSlug: b1 ? slugs.a : slugs.b,
            redSlug: b1 ? slugs.b : slugs.a,
            draft: {
              bluePicks: (b1 ? eg.team1 : eg.team2).map((p) => p.c),
              redPicks: (b1 ? eg.team2 : eg.team1).map((p) => p.c),
            },
          };
        }),
      })
    : "";

  return (
    <span className="inline-flex items-center gap-2">
      {cur && (cur.team1.length > 0 || cur.team2.length > 0) && (
        <BroadcastCardButton
          data={() => {
            const bluePicks = blueIsTeam1 ? cur.team1 : cur.team2;
            const redPicks = blueIsTeam1 ? cur.team2 : cur.team1;
            const mapPick = (p: { c: string; player: string; role: string }) => {
              const rIdx = ROLE_ORDER.indexOf(p.role);
              return {
                c: p.c,
                role: rIdx >= 0 ? roleName(ROLE_LABELS[rIdx]) : undefined,
                player: p.player || undefined,
              };
            };
            return draftBoardCard({
              blue: {
                name: blueIsTeam1 ? match.team1Name : match.team2Name,
                bans: [],
                picks: bluePicks.map(mapPick),
              },
              red: {
                name: blueIsTeam1 ? match.team2Name : match.team1Name,
                bans: [],
                picks: redPicks.map(mapPick),
              },
              period: `${match.leagueName} · ${tl("Game {n}", { n: gameNum })}`,
              earlier: earlier.map((eg) => {
                const b1 = eg.blueIsTeam1 !== false;
                return {
                  blue: (b1 ? eg.team1 : eg.team2).map((p) => p.c),
                  red: (b1 ? eg.team2 : eg.team1).map((p) => p.c),
                };
              }),
            });
          }}
          name={`${match.team1Code}-vs-${match.team2Code}-game${gameNum}-draft`}
          label={tl("Overview card")}
        />
      )}
      {slugs && (
        <HubLink
          to={{ kind: "draft", query }}
          className="inline-flex items-center gap-1 text-[10px] font-semibold text-rw-accent hover:underline"
        >
          <Swords className="w-3 h-3" />
          {tl("Draft board")}
        </HubLink>
      )}
    </span>
  );
};
