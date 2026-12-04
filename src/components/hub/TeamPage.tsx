/**
 * Team page, in tabs (each its own address, /team/t1/<tab>): Overview (record, next match, recent series, this
 * year's roster, storylines, titles), Stats (any period, league ranks), Matches (every series, rivals), History (tournaments with
 * placements, roster by year) and Champions.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Palette, RotateCcw, Trophy } from "lucide-react";
import { tl, tk, roleName, regionName, eventTitle, tc, tn, fmtDec } from "../../i18n";
import type { AppSettings } from "../../types";
import { loadSettings, saveSettings } from "../../api";
import { applyTheme, DEFAULT_THEME, TEAM_THEME_BY_SLUG, type ThemeName } from "../../theme";
import { winRate } from "../../stats";
import { bare, loadHubTeam, loadMoves, loadPlayerGames, loadTeamGames, loadTeamGames2y, matchesChampSearch, normText, prettySlug, resolveChampSlug, resolveEventSlug, resolveLeagueSlug, resolvePlayerSlug, resolveTeamAlias, sameChamp, searchAlias } from "../../hub/data";
import { normalizeRole } from "../../hub/champAgg";
import { currentHubRoute, hubShareUrl, navigateHub, type HubRoute } from "../../hub/route";
import { PageTabs, type PageTab } from "./PageTabs";
import type { HubTeam, PlayerGameRow, RosterMovesFile, TeamGameRow } from "../../hub/types";
import { useDDragon } from "../../hub/ddragon";
import { TeamSeriesArchive } from "./Archives";
import { PeriodPicker, QuickPeriods, TeamPeriodStats, playstyleTags } from "./PeriodStats";
import { PeriodKey, inPeriod, latestYearRow, matchesPeriodEvent, periodOptions, teamAgg, teamRowRef } from "../../hub/period";
import { TeamRanks } from "./Ranks";
import { OwnStorylines } from "./Storylines";
import { CaptureContext, card, ChampIcon, ChampLink, EventLink, fmtDate, fmtNum, fmtUsd, fmtUsdShort, HubLink, isContractExpiringSoon, isContractInExpiringWindow, isFresh, Loading, Page, PlayerLink, PlayerPhoto, ratingTextClass, RevealButton, Section, Stat, td, TeamLink, TeamLogo, th, useHidden, useHiddenCheck, useLoad, usePageTitle, PhotosLink, FollowFeeds } from "./ui";
import { Sparkline } from "./Sparkline";
import { TeamOpponentsChart, WinBar } from "./OpponentChart";
import { TeamFormAndSideCard } from "./VisualAnalytics";
import { STable } from "../STable";
import { SectionCard, BroadcastCardButton, teamCareerCardData } from "./BroadcastCard";
import { champName } from "../../champions";
import { NextMatch } from "./NextMatch";
import { EntityHero, heroBtn, heroLink } from "./EntityHero";
import { useTeamLogo } from "../../hub/riotCatalog";

const select = "bg-rw-bg border border-rw-border rounded-lg px-2 py-1 text-xs text-rw-text";

const STARTER_ROLE_ORDER = ["Top", "Jungle", "Mid", "Bot", "Support"] as const;

/** Merge fast-refreshed moves-live signings/departures onto static team starters before the next full build. */
export function mergeTeamLiveStarters(
  teamSlug: string,
  starters?: [string, string, string][],
  movesList?: RosterMovesFile["list"],
): { starters: [string, string, string][]; liveSigned: Set<string> } {
  const liveSigned = new Set<string>();
  const base = starters ? [...starters] : [];
  if (!movesList || movesList.length === 0) {
    return { starters: base, liveSigned };
  }
  const latestByPlayer = new Map<string, RosterMovesFile["list"][number]>();
  for (const m of movesList) {
    const pSlug = resolvePlayerSlug(m.u || m.n) || m.u;
    if (pSlug && !latestByPlayer.has(pSlug)) {
      latestByPlayer.set(pSlug, m);
    }
  }
  const departed = new Set<string>();
  const arrivals: [string, string, string][] = [];
  for (const [pSlug, m] of latestByPlayer) {
    const fromSlug = resolveTeamAlias(m.from.u || m.from.n) || m.from.u;
    const toSlug = resolveTeamAlias(m.to.u || m.to.n) || m.to.u;
    if (toSlug === teamSlug && m.to.g === 0) {
      const role = (m.r ? normalizeRole(m.r) : null) || "";
      if (role) arrivals.push([m.n, pSlug, role]);
    } else if (fromSlug === teamSlug && toSlug !== teamSlug && (!m.from.to || m.d >= m.from.to)) {
      departed.add(pSlug);
    }
  }
  const merged = base.filter(([, su]) => !departed.has(su));
  const usedSlugs = new Set(merged.map(([, su]) => su).filter(Boolean));
  const usedRoles = new Set(merged.map(([, , sr]) => sr));
  for (const [sn, su, sr] of arrivals) {
    if (usedSlugs.has(su) || usedRoles.has(sr)) continue;
    merged.push([sn, su, sr]);
    usedSlugs.add(su);
    usedRoles.add(sr);
    liveSigned.add(su);
  }
  const orderIdx = (r: string) => {
    const idx = STARTER_ROLE_ORDER.indexOf(r as (typeof STARTER_ROLE_ORDER)[number]);
    return idx >= 0 ? idx : STARTER_ROLE_ORDER.length;
  };
  merged.sort((a, b) => orderIdx(a[2]) - orderIdx(b[2]));
  return { starters: merged, liveSigned };
}

/** Show the Current lineup strip when starters include a new signing or have open slots after departures. */
export function shouldShowCurrentStarters(
  starters?: [string, string, string][],
  latestRosterPlayers?: { u?: string | null }[],
  liveSigned?: Set<string>,
): boolean {
  if (!starters || starters.length === 0) return false;
  if (liveSigned && liveSigned.size > 0 && starters.some(([, su]) => liveSigned.has(su))) return true;
  const latestSlugs = new Set((latestRosterPlayers || []).map((x) => x.u).filter(Boolean));
  const hasVacancy = starters.length < 5 && latestSlugs.size > starters.length;
  return hasVacancy || starters.some(([, su]) => !latestSlugs.has(su));
}

/** Query string for TeamPage's Roster builder link, comparing new offseason starters against the played season roster. */
export function teamRosterBuilderQuery(
  teamSlug: string,
  rosterYear: string,
  showCurrent: boolean,
  latestRosterYear?: string,
): string {
  const p = new URLSearchParams({ team: teamSlug, p: `y${rosterYear}` });
  if (showCurrent && (!latestRosterYear || rosterYear === latestRosterYear)) {
    p.set("vs", teamSlug);
    p.set("vp", `y${rosterYear}`);
  }
  return p.toString();
}

const ContractBadge: React.FC<{ ct: string; playerQuery: string }> = ({ ct, playerQuery }) => {
  const ctExpiredSoon = isContractExpiringSoon(ct);
  const label = `'${ct.slice(2, 4)}`;
  const title = tl("Contract until {date}", { date: fmtDate(ct) });
  if (isContractInExpiringWindow(ct)) {
    return (
      <HubLink
        to={{ kind: "moves", query: `tab=contracts&q=${encodeURIComponent(playerQuery)}` }}
        title={title}
        className={`text-[10px] font-mono tabular-nums px-1 rounded border leading-4 ${
          ctExpiredSoon
            ? "border-rw-accent/45 bg-rw-accent/10 text-rw-accent hover:border-rw-accent"
            : "border-rw-border text-rw-muted hover:text-rw-text hover:border-rw-accent/40"
        }`}
      >
        {label}
      </HubLink>
    );
  }
  return (
    <span title={title} className="text-[10px] font-mono tabular-nums px-1 rounded border leading-4 border-rw-border text-rw-muted">
      {label}
    </span>
  );
};

/** The tabs' names (the address says the key: /team/t1/matches) */
const TAB_LABEL: Record<string, string> = {
  "": tk("Overview"),
  stats: tk("Stats"),
  matches: tk("Matches"),
  history: tk("History"),
  champions: tk("Champions"),
};

export const TeamPage: React.FC<{
  slug: string;
  tab?: string;
  settings?: AppSettings;
  onUpdateSettings?: (s: Partial<AppSettings>) => void;
}> = ({ slug, tab, settings, onUpdateSettings }) => {
  const resolvedTab = tab === "series" ? "matches" : tab === "tournaments" ? "history" : tab && TAB_LABEL[tab] ? tab : "";
  // reached by an old or short address (/team/hle): show the team's own address, once this team's file is in and
  // only while its page is still the one open (moving to another team mustn't bounce back)
  const state = useLoad(
    () =>
      loadHubTeam(slug).then((t) => {
        const now = currentHubRoute();
        if (t.u && t.u !== slug && now.kind === "team" && now.slug === slug)
          navigateHub({ kind: "team", slug: t.u, ...("tab" in now && now.tab ? { tab: now.tab === "series" ? "matches" : now.tab === "tournaments" ? "history" : now.tab } : {}), ...("query" in now && now.query ? { query: now.query } : {}) }, { replace: true });
        return t;
      }),
    [slug],
  );
  usePageTitle(state.data ? (resolvedTab && TAB_LABEL[resolvedTab] ? `${state.data.name} · ${tl(TAB_LABEL[resolvedTab])}` : state.data.name) : undefined);
  useDDragon();
  return (
    <Page state={state}>
      {(t) => (
        <CaptureContext.Provider value={t.name}>
          <TeamView t={t} tab={resolvedTab} settings={settings} onUpdateSettings={onUpdateSettings} />
        </CaptureContext.Provider>
      )}
    </Page>
  );
};

const TeamView: React.FC<{
  t: HubTeam;
  tab: string;
  settings?: AppSettings;
  onUpdateSettings?: (s: Partial<AppSettings>) => void;
}> = ({ t, tab, settings, onUpdateSettings }) => {
  const matchingTheme = TEAM_THEME_BY_SLUG[t.u];
  const [localTheme, setLocalTheme] = useState<ThemeName>(() => settings?.theme || loadSettings().theme || DEFAULT_THEME);
  useEffect(() => {
    setLocalTheme(settings?.theme || loadSettings().theme || DEFAULT_THEME);
  }, [settings?.theme]);
  const setAppTheme = (next: ThemeName) => {
    setLocalTheme(next);
    if (onUpdateSettings) {
      onUpdateSettings({ theme: next });
    } else {
      saveSettings({ ...loadSettings(), theme: next });
      applyTheme(next);
    }
  };
  const isPreviewed = useMemo(() => {
    if (!matchingTheme) return false;
    try {
      return typeof sessionStorage !== "undefined" && sessionStorage.getItem("rw_theme_preview") === matchingTheme;
    } catch {
      return false;
    }
  }, [matchingTheme, localTheme]);
  const worlds = t.titles.filter((x) => x.kind === "Worlds").length;
  const msi = t.titles.filter((x) => x.kind === "MSI").length;
  const firstStand = t.titles.filter((x) => x.kind === "First Stand").length;
  const oldNames = t.names.filter((n) => n.n !== t.name);
  // Riot's logo when it has one; otherwise the top card shows the team's short name in a tile
  const logo = useTeamLogo(t.name, t.codes[0]);
  const nowRoute = currentHubRoute();
  const routeQuery = nowRoute.kind === "team" && nowRoute.slug === t.u ? nowRoute.query : undefined;
  const urlParams = useMemo(
    () => new URLSearchParams(routeQuery ?? (typeof window !== "undefined" ? window.location.search : "")),
    [routeQuery],
  );
  const asParam = urlParams.get("as") || "";
  const rawPeriod = urlParams.get("p") || urlParams.get("period") || "";
  const yParam =
    urlParams.get("y") ||
    urlParams.get("year") ||
    (/^y:?(\d{4})$/.test(rawPeriod) ? /^y:?(\d{4})$/.exec(rawPeriod)![1] : /^\d{4}$/.test(rawPeriod) ? rawPeriod : "");
  const pParam =
    rawPeriod && /^y:?(\d{4})$/.test(rawPeriod)
      ? `y${/^y:?(\d{4})$/.exec(rawPeriod)![1]}`
      : rawPeriod && /^\d{4}$/.test(rawPeriod)
        ? `y${rawPeriod}`
        : rawPeriod && rawPeriod.startsWith("e:")
          ? `e:${resolveEventSlug(rawPeriod.slice(2))}`
          : rawPeriod ||
            (yParam && /^\d{4}$/.test(yParam)
              ? `y${yParam}`
              : urlParams.get("event")
                ? `e:${resolveEventSlug(urlParams.get("event")!.startsWith("e:") ? urlParams.get("event")!.slice(2) : urlParams.get("event")!)}`
                : urlParams.get("patch")
                  ? urlParams.get("patch")!.startsWith("p:")
                    ? urlParams.get("patch")!
                    : `p:${urlParams.get("patch")!.replace(/^p/i, "")}`
                  : "");
  const pYr = pParam && /^y(\d{4})$/.exec(pParam)?.[1] ? /^y(\d{4})$/.exec(pParam)![1] : "";
  const pEv = pParam && pParam.startsWith("e:") ? pParam.slice(2) : "";
  const pPatch = pParam && pParam.startsWith("p:") ? pParam.slice(2) : "";
  const pChamp = urlParams.get("champ") ? resolveChampSlug(urlParams.get("champ")!) : "";
  const pVsChamp = urlParams.get("vschamp") ? resolveChampSlug(urlParams.get("vschamp")!) : "";
  const pPlayer = urlParams.get("player") ? resolvePlayerSlug(urlParams.get("player")!) : "";
  const pVsPlayer = urlParams.get("vsplayer") ? resolvePlayerSlug(urlParams.get("vsplayer")!) : "";
  const pVsTeam = urlParams.get("vs") || urlParams.get("vsteam") || "";
  const pRole = urlParams.get("role") || "";
  const qParam = urlParams.get("q") || urlParams.get("vs") || urlParams.get("team") || urlParams.get("event") || "";
  const matchesTeamEvent = (x: HubTeam["events"][number], term: string) => {
    const hay = `${normText(x.en)} ${normText(x.e || "")} ${normText(x.as || "")} ${x.date || ""}`;
    const hayBare = bare(hay);
    const canonAs = resolveTeamAlias(x.as || t.u);
    const qAlias = searchAlias(term);
    return (
      hay.includes(term) ||
      (bare(term).length >= 2 && hayBare.includes(bare(term))) ||
      Boolean(qAlias && (hay.includes(normText(qAlias)) || (bare(qAlias).length >= 2 && hayBare.includes(bare(qAlias))))) ||
      (canonAs ? resolveTeamAlias(qAlias || term) === canonAs || resolveTeamAlias(term) === canonAs : false) ||
      matchesPeriodEvent(x.e || "", x.en || "", term)
    );
  };
  const validEventQ = useMemo(() => {
    const rawTerms = [urlParams.get("event"), ...qParam.split(/[,|]+|\s+vs\.?\s+|\s+v\s+/i)]
      .map((x) => normText(x || ""))
      .filter(Boolean);
    const uniq = [...new Set(rawTerms)];
    if (!uniq.length || !t.events.length) return "";
    const matching = uniq.filter((term) => t.events.some((ev) => matchesTeamEvent(ev, term)));
    return matching.join(", ");
  }, [qParam, urlParams.get("event"), t.events, t.u]); // eslint-disable-line react-hooks/exhaustive-deps
  const [allEvents, setAllEvents] = useState(false);
  const [eventSearch, setEventSearch] = useState(validEventQ);
  const userTypedEventRef = useRef(false);
  useEffect(() => {
    if (!userTypedEventRef.current) {
      setEventSearch(validEventQ);
    }
  }, [validEventQ]);
  const [recentHidden, revealRecent] = useHidden(`team-recent:${t.u}`, t.recent[0]?.date);
  const eventTerms = eventSearch
    .split(/[,|]+|\s+vs\.?\s+|\s+v\s+/i)
    .map((x) => normText(x))
    .filter(Boolean);
  const filteredEvents = eventTerms.length
    ? t.events.filter((x) => eventTerms.some((term) => matchesTeamEvent(x, term)))
    : t.events;
  const events = allEvents || eventTerms.length ? filteredEvents : filteredEvents.slice(0, 15);
  // the section cards leave out what spoiler mode hides
  const hiddenCheck = useHiddenCheck();
  const cardSub = t.region ? regionName(t.region) : undefined;
  const tabs: PageTab[] = [
    { key: "", label: TAB_LABEL[""] },
    { key: "stats", label: TAB_LABEL.stats },
    { key: "matches", label: TAB_LABEL.matches, count: t.sg },
    { key: "history", label: TAB_LABEL.history, count: t.events.length },
    ...(t.champs.length ? [{ key: "champions", label: TAB_LABEL.champions }] : []),
  ];
  const to = (key: string): HubRoute => {
    const q = new URLSearchParams({
      ...(pParam ? { p: pParam } : {}),
      ...(pChamp ? { champ: pChamp } : {}),
      ...(pVsChamp ? { vschamp: pVsChamp } : {}),
      ...(pPlayer ? { player: pPlayer } : {}),
      ...(pVsPlayer ? { vsplayer: pVsPlayer } : {}),
      ...(pVsTeam ? { vs: pVsTeam } : {}),
      ...(pRole ? { role: pRole } : {}),
      ...(asParam ? { as: asParam } : {}),
      ...(qParam && !urlParams.get("event") ? { q: qParam } : {}),
    }).toString();
    return {
      kind: "team",
      slug: t.u,
      ...(key ? { tab: key } : {}),
      ...(q ? { query: q } : {}),
    };
  };
  const overview = tab === "";
  const initialRosterYear = useMemo(() => {
    if (yParam && t.roster.some((r) => r.y === yParam)) return yParam;
    if (asParam) {
      const m =
        t.names.find((n) => n.n.toLowerCase() === asParam.toLowerCase()) ||
        t.years.find((y) => y.as.toLowerCase() === asParam.toLowerCase());
      const yr = m ? ("to" in m ? m.to.slice(0, 4) : m.y) : "";
      if (yr && t.roster.some((r) => r.y === yr)) return yr;
    }
    return t.roster[0]?.y || "";
  }, [t.roster, t.names, t.years, asParam, yParam]);
  const [rosterYear, setRosterYear] = useState(initialRosterYear);
  useEffect(() => {
    setRosterYear(initialRosterYear);
  }, [initialRosterYear]);
  const activeRoster = (overview ? t.roster.find((r) => r.y === rosterYear) || t.roster[0] : t.roster[0]);
  const liveMoves = useLoad(loadMoves, []);
  const { starters: currentStarters, liveSigned } = useMemo(
    () => mergeTeamLiveStarters(t.u, t.starters, liveMoves.data?.list),
    [t.u, t.starters, liveMoves.data?.list],
  );
  const showCurrentStarters = overview && shouldShowCurrentStarters(currentStarters, t.roster[0]?.p, liveSigned);
  // this year's roster on the Overview (with 1-click year pills for every historical season), every year's under History
  const rosterSection = t.roster.length > 0 && (
    <Section
      title={tl("Roster")}
      right={
        activeRoster ? (
          <span className="flex flex-wrap items-center gap-2">
            <HubLink
              to={{
                kind: "compare",
                mode: "team",
                a: t.u,
                period: `y${activeRoster.y}`,
              }}
              className="text-[11px] text-rw-accent hover:underline"
            >
              {tl("Compare")} →
            </HubLink>
            <HubLink
              to={{ kind: "prep", a: t.u, period: `y${activeRoster.y}` }}
              className="text-[11px] text-rw-accent hover:underline"
            >
              {tl("Match prep")} →
            </HubLink>
            <HubLink
              to={{
                kind: "draft",
                query: `teams=${encodeURIComponent(t.u)}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}&p=y${encodeURIComponent(activeRoster.y)}`,
              }}
              className="text-[11px] text-rw-accent hover:underline"
            >
              {tl("Draft board")} →
            </HubLink>
            <HubLink
              to={{
                kind: "items",
                query: new URLSearchParams({
                  team: t.u,
                  ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                  year: activeRoster.y,
                }).toString(),
              }}
              className="text-[11px] text-rw-accent hover:underline"
            >
              {tl("Item history")} →
            </HubLink>
            <HubLink
              to={{
                kind: "finder",
                query: new URLSearchParams({
                  team: t.u,
                  ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                  year: activeRoster.y,
                }).toString(),
              }}
              className="text-[11px] text-rw-accent hover:underline"
            >
              {tl("Game finder")} →
            </HubLink>
            <HubLink
              to={{
                kind: "leaders",
                query: new URLSearchParams({
                  team: t.u,
                  ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                  year: activeRoster.y,
                }).toString(),
              }}
              className="text-[11px] text-rw-accent hover:underline"
            >
              {tl("Player leaderboards")} →
            </HubLink>
            <HubLink
              to={{
                kind: "rankings",
                ...(t.rating?.league
                  ? { query: `league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` }
                  : {}),
              }}
              className="text-[11px] text-rw-accent hover:underline"
            >
              {tl("Power rankings")} →
            </HubLink>
            <HubLink
              to={{
                kind: "tiers",
                query: new URLSearchParams({
                  team: t.u,
                  ...(t.rating?.league
                    ? {
                        scope: resolveLeagueSlug(t.rating.league) || t.rating.league,
                        league: resolveLeagueSlug(t.rating.league) || t.rating.league,
                      }
                    : {}),
                  key: `y${activeRoster.y}`,
                  year: activeRoster.y,
                }).toString(),
              }}
              className="text-[11px] text-rw-accent hover:underline"
            >
              {tl("Pro tier list")} →
            </HubLink>
            <HubLink
              to={{
                kind: "team",
                slug: t.u,
                tab: "stats",
                query: `p=y${encodeURIComponent(activeRoster.y)}`,
              }}
              className="text-[11px] text-rw-accent hover:underline"
            >
              {`${tl("Stats for")} ${activeRoster.y}`}
            </HubLink>
            <HubLink
              to={{
                kind: "gm",
                query: teamRosterBuilderQuery(t.u, activeRoster.y, showCurrentStarters, t.roster[0]?.y),
              }}
              className="text-[11px] text-rw-accent hover:underline"
            >
              {tl("Roster builder")} →
            </HubLink>
            {((currentStarters && currentStarters.length > 0) ||
              (t.contracts && Object.keys(t.contracts).length > 0) ||
              t.years.some((y) => Number(y.y) >= new Date().getFullYear() - 1)) && (
              <HubLink
                to={{ kind: "moves", query: `q=${encodeURIComponent(t.u)}` }}
                className="text-[11px] text-rw-accent hover:underline"
              >
                {tl("Roster moves")} →
              </HubLink>
            )}
            <SectionCard
              section={tl("Roster")}
              name={t.name}
              sub={activeRoster.y}
              rows={() => activeRoster.p.map((x, idx) => ({ rank: idx + 1, team: t.name, label: x.n, sub: roleName(x.r), value: tl("{n} games", { n: x.g }) }))}
            />
          </span>
        ) : undefined
      }
    >
      <div className="space-y-2">
        {showCurrentStarters && currentStarters.length > 0 && (() => {
          const latestSlugs = new Set((t.roster[0]?.p || []).map((x) => x.u).filter(Boolean));
          return (
            <div className="text-xs flex flex-wrap items-center gap-x-2.5 gap-y-1.5 pb-1.5 border-b border-rw-border/60">
              <span className="text-rw-accent font-semibold whitespace-nowrap">{tl("Current")}</span>
              {currentStarters.map(([sn, su, sr]) => {
                const ct = t.contracts?.[su];
                const isNewSigning = !latestSlugs.has(su) || liveSigned.has(su);
                return (
                  <span key={su + sr} className="inline-flex items-center gap-1.5 whitespace-nowrap">
                    <HubLink to={{ kind: "player", slug: su }} className="shrink-0 hover:opacity-80" title={sn}>
                      <PlayerPhoto name={sn} team={t.name} slug={su} size={22} />
                    </HubLink>
                    <PlayerLink name={sn} u={su} />
                    {su ? (
                      <HubLink
                        to={{ kind: "player", slug: su, tab: "stats", ...(isNewSigning ? {} : { query: `team=${encodeURIComponent(t.u)}` }) }}
                        className="text-rw-muted hover:text-rw-accent hover:underline"
                      >
                        {roleName(sr)}
                      </HubLink>
                    ) : (
                      <span className="text-rw-muted">{roleName(sr)}</span>
                    )}
                    {isNewSigning &&
                      (su ? (
                        <HubLink
                          to={{ kind: "moves", query: `q=${encodeURIComponent(su)}` }}
                          title={tl("Roster moves")}
                          className="px-1.5 py-0.5 rounded border border-rw-teal/40 bg-rw-teal/10 text-[10px] font-semibold text-rw-teal leading-none hover:border-rw-teal"
                        >
                          {tl("Signed")}
                        </HubLink>
                      ) : (
                        <span className="px-1.5 py-0.5 rounded border border-rw-teal/40 bg-rw-teal/10 text-[10px] font-semibold text-rw-teal leading-none">
                          {tl("Signed")}
                        </span>
                      ))}
                    {ct && <ContractBadge ct={ct} playerQuery={su} />}
                    <PhotosLink q={sn} iconOnly className="text-rw-muted hover:text-rw-accent" />
                  </span>
                );
              })}
            </div>
          );
        })()}
        {overview && t.roster.length > 1 && (
          <div data-nocapture="1" className="flex flex-wrap items-center gap-1 text-[11px]">
            {t.roster.map((yr) => {
              const eraName = t.years.find((y) => y.y === yr.y)?.as;
              return (
                <button
                  key={yr.y}
                  type="button"
                  onClick={() => setRosterYear(yr.y)}
                  title={eraName && eraName !== t.name ? `${yr.y} (${eraName})` : yr.y}
                  className={`px-2 py-0.5 rounded-full border tabular-nums ${
                    activeRoster?.y === yr.y
                      ? "border-rw-accent bg-rw-accent/15 text-rw-text font-semibold"
                      : "border-rw-border text-rw-sub hover:text-rw-text hover:border-rw-accent/50"
                  }`}
                >
                  {yr.y}
                </button>
              );
            })}
          </div>
        )}
        {(overview ? (activeRoster ? [activeRoster] : []) : t.roster).map((yr) => {
          const eraName = t.years.find((y) => y.y === yr.y)?.as;
          const yrStatsQ = `p=y${yr.y}`;
          return (
            <div key={yr.y} className="text-xs flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
              <HubLink
                to={{ kind: "team", slug: t.u, tab: "stats", query: yrStatsQ }}
                title={`${tl("Stats for")} ${yr.y}`}
                className="text-rw-muted hover:text-rw-accent hover:underline font-semibold whitespace-nowrap"
              >
                {yr.y}
                {eraName && eraName !== t.name ? ` (${eraName})` : ""}
              </HubLink>
              {yr.p.map((p, i) => {
                const pSlug = p.u || resolvePlayerSlug(p.n);
                const pRoleStatsQ = `p=y${yr.y}&team=${encodeURIComponent(t.u)}`;
                const ct = yr.y === t.roster[0]?.y && p.u ? t.contracts?.[p.u] : undefined;
                return (
                <span key={p.n + i} className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  {i > 0 && !overview && <span className="text-rw-muted/60 mr-0.5">·</span>}
                  <HubLink to={{ kind: "player", slug: pSlug }} className="shrink-0 hover:opacity-80" title={p.n}>
                    <PlayerPhoto name={p.n} team={eraName || t.name} slug={p.u ?? undefined} size={overview ? 22 : 18} />
                  </HubLink>
                  <PlayerLink name={p.n} u={p.u} />
                  {p.u ? (
                    <HubLink
                      to={{ kind: "player", slug: p.u, tab: "stats", query: pRoleStatsQ }}
                      className="text-rw-muted hover:text-rw-accent hover:underline"
                      title={`${tl("Stats for")} ${yr.y}`}
                    >
                      {roleName(p.r)}
                    </HubLink>
                  ) : (
                    <span className="text-rw-muted">{roleName(p.r)}</span>
                  )}
                  {ct && <ContractBadge ct={ct} playerQuery={p.u || p.n} />}
                  {overview && <PhotosLink q={p.n} iconOnly className="text-rw-muted hover:text-rw-accent" />}
                </span>
                );
              })}
            </div>
          );
        })}
        {overview && t.roster.length > 1 && (
          <HubLink to={to("history")} className="text-[11px] text-rw-accent hover:underline">
            {tl("Every roster since {year}", { year: t.roster[t.roster.length - 1].y })}
          </HubLink>
        )}
      </div>
    </Section>
  );
  return (
    <div>
      {/* the team's name on every tab; its numbers, old names and buttons on the Overview */}
      <EntityHero
        tabbed
        compact={!overview}
        media={
          logo ? (
            <TeamLogo
              name={t.name}
              code={t.codes[0]}
              sizeClass={overview ? "w-[72px] h-[72px] md:w-[104px] md:h-[104px]" : "w-10 h-10 sm:w-12 sm:h-12"}
              className="drop-shadow-[0_8px_18px_rgba(0,0,0,0.5)]"
            />
          ) : (
            <span
              className={`flex items-center justify-center rounded-2xl bg-rw-raised border border-rw-border font-num font-bold text-rw-accent ${
                overview ? "w-[72px] h-[72px] md:w-[104px] md:h-[104px] text-[22px] md:text-[30px]" : "w-10 h-10 sm:w-12 sm:h-12 text-[15px]"
              }`}
            >
              {(t.codes[0] || t.name).slice(0, 4)}
            </span>
          )
        }
        title={
          <>
            {t.name}
            {t.codes.length > 0 && <span className="text-rw-muted text-[0.5em] font-semibold ml-2 align-middle">{t.codes.slice(0, 3).join(" · ")}</span>}
          </>
        }
        lines={
          <p>
            {(
              [
                t.region ? (
                  <HubLink
                    key="region"
                    to={{
                      kind: "leagues",
                      query: `q=${encodeURIComponent(t.region)}${pYr ? `&year=${encodeURIComponent(pYr)}` : ""}`,
                    }}
                    className="hover:text-rw-accent hover:underline"
                  >
                    {regionName(t.region, t.region)}
                  </HubLink>
                ) : null,
                <HubLink
                  key="span"
                  to={{
                    kind: "finder",
                    query: (() => {
                      const opp0 = t.opps.map((o) => o.u || resolveTeamAlias(o.n) || prettySlug(o.n)).find((s) => s && s !== t.u);
                      const rP = [...new Set((activeRoster?.p || []).map((x) => x.u || resolvePlayerSlug(x.n)).filter(Boolean))].slice(0, 2);
                      const c0 = pChamp || (t.champs[0]?.c ? resolveChampSlug(t.champs[0].c) : "");
                      const c1 = t.champs.map((x) => resolveChampSlug(x.c)).find((s) => s && s !== c0);
                      return new URLSearchParams({
                        team: t.u,
                        ...(opp0 ? { vs: opp0 } : {}),
                        ...(rP[0] ? { player: rP[0] } : {}),
                        ...(rP[1] ? { vsplayer: rP[1] } : {}),
                        ...(c0 ? { champ: c0 } : {}),
                        ...(c1 ? { vschamp: c1 } : {}),
                        ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                        ...(pEv ? { event: pEv } : pPatch ? { patch: pPatch } : pYr ? { year: pYr } : {}),
                      }).toString();
                    })(),
                  }}
                  className="hover:text-rw-accent hover:underline"
                >
                  {tl("Pro games from {from} to {to}", { from: fmtDate(t.from), to: fmtDate(t.to) })}
                </HubLink>,
                t.disbanded ? tl("Disbanded") : null,
              ] as React.ReactNode[]
            )
              .filter(Boolean)
              .map((item, idx) => (
                <React.Fragment key={idx}>
                  {idx > 0 && " · "}
                  {item}
                </React.Fragment>
              ))}
          </p>
        }
        extra={
          overview && oldNames.length > 0 ? (
            <p className="text-[13px] text-rw-sub">
              {tl("Also played as:")}{" "}
              {oldNames.map((n, i) => {
                const targetYr = n.to.slice(0, 4);
                return (
                  <span key={n.n + n.from}>
                    {i > 0 && ", "}
                    <button
                      type="button"
                      onClick={() => setRosterYear(targetYr)}
                      title={`${tl("Stats for")} ${targetYr}`}
                      className={`hover:underline ${activeRoster?.y === targetYr ? "text-rw-accent font-semibold" : "text-rw-text"}`}
                    >
                      {n.n}
                    </button>{" "}
                    <HubLink
                      to={{ kind: "team", slug: t.u, tab: "stats", query: `p=y${targetYr}` }}
                      className="text-rw-muted hover:text-rw-accent hover:underline"
                      title={`${tl("Stats for")} ${targetYr}`}
                    >
                      ({n.from.slice(0, 4)}
                      {n.to.slice(0, 4) !== n.from.slice(0, 4) ? `–${n.to.slice(0, 4)}` : ""})
                    </HubLink>
                  </span>
                );
              })}
              {". "}
              {tl("All of it counts here.")}
            </p>
          ) : undefined
        }
        aside={
          <>
            {(() => {
              const opp0Slug = t.opps.map((o) => o.u || resolveTeamAlias(o.n) || prettySlug(o.n)).find((s) => s && s !== t.u);
              const heroChamp = pChamp || (t.champs[0]?.c ? resolveChampSlug(t.champs[0].c) : undefined);
              const vsChamp = t.champs.map((x) => resolveChampSlug(x.c)).find((s) => s && s !== heroChamp);
              const qChamps = [heroChamp, vsChamp].filter(Boolean).join(",");
              const rPlayers = [
                ...new Set(
                  [pPlayer, ...((activeRoster || t.roster[0])?.p || []).map((x) => x.u || resolvePlayerSlug(x.n))].filter(Boolean),
                ),
              ].slice(0, 2);
              const p0Slug = rPlayers[0];
              const p1Slug = rPlayers[1];
              return (
                <>
                  {overview && (
                    <div className="flex flex-wrap gap-2 md:justify-end">
                      <HubLink to={{ kind: "compare", mode: "team", a: t.u, ...(opp0Slug ? { b: opp0Slug } : {}), ...(pParam ? { period: pParam } : {}) }} className={heroBtn(true)}>
                        {tl("Compare")}
                      </HubLink>
                      <HubLink to={{ kind: "prep", a: t.u, ...(opp0Slug ? { b: opp0Slug } : {}), ...(pParam ? { period: pParam } : {}) }} className={heroBtn()}>
                        {tl("Match prep")}
                      </HubLink>
                      <HubLink
                        to={{
                          kind: "draft",
                          query: new URLSearchParams({
                            teams: `${t.u}${opp0Slug ? `,${opp0Slug}` : ""}`,
                            ...(p0Slug ? { player: p0Slug } : {}),
                            ...(p1Slug ? { vsplayer: p1Slug } : {}),
                            ...(qChamps ? { champ: qChamps } : {}),
                            ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                            ...(pParam ? { p: pParam } : {}),
                          }).toString(),
                        }}
                        className={heroBtn()}
                      >
                        {tl("Draft board")}
                      </HubLink>
                      <BroadcastCardButton hero data={() => teamCareerCardData(t)} name={`${t.name}-overview`} label={tl("Overview card")} />
                      <CopyTeamPost t={t} />
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 md:justify-end">
                    {!overview && (
                      <>
                        <HubLink to={{ kind: "compare", mode: "team", a: t.u, ...(opp0Slug ? { b: opp0Slug } : {}), ...(pParam ? { period: pParam } : {}) }} className={heroLink}>
                          {tl("Compare")}
                        </HubLink>
                        <HubLink to={{ kind: "prep", a: t.u, ...(opp0Slug ? { b: opp0Slug } : {}), ...(pParam ? { period: pParam } : {}) }} className={heroLink}>
                          {tl("Match prep")}
                        </HubLink>
                        <HubLink
                          to={{
                            kind: "draft",
                            query: new URLSearchParams({
                              teams: `${t.u}${opp0Slug ? `,${opp0Slug}` : ""}`,
                              ...(p0Slug ? { player: p0Slug } : {}),
                              ...(p1Slug ? { vsplayer: p1Slug } : {}),
                              ...(qChamps ? { champ: qChamps } : {}),
                              ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                              ...(pParam ? { p: pParam } : {}),
                            }).toString(),
                          }}
                          className={heroLink}
                        >
                          {tl("Draft board")}
                        </HubLink>
                      </>
                    )}
                    {heroChamp && (
                      <HubLink
                        to={{
                          kind: "counters",
                          query: new URLSearchParams({
                            champ: heroChamp,
                            ...(vsChamp ? { vs: vsChamp } : {}),
                            ...(p0Slug ? { player: p0Slug } : {}),
                            ...(p1Slug ? { vsplayer: p1Slug } : {}),
                            team: t.u,
                            ...(opp0Slug ? { vsteam: opp0Slug } : {}),
                            ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                            ...(pEv ? { event: pEv } : pPatch ? { patch: pPatch } : pYr ? { patch: `y${pYr}`, year: pYr } : {}),
                          }).toString(),
                        }}
                        className={heroLink}
                      >
                        {tl("Counters")}
                      </HubLink>
                    )}
                    <HubLink
                      to={{
                        kind: "items",
                        query: new URLSearchParams({
                          team: t.u,
                          ...(opp0Slug ? { vs: opp0Slug } : {}),
                          ...(p0Slug ? { player: p0Slug } : {}),
                          ...(p1Slug ? { vsplayer: p1Slug } : {}),
                          ...(heroChamp ? { champ: heroChamp } : {}),
                          ...(vsChamp ? { vschamp: vsChamp } : {}),
                          ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                          ...(pEv ? { event: pEv } : pPatch ? { patch: pPatch } : pYr ? { year: pYr } : {}),
                        }).toString(),
                      }}
                      className={heroLink}
                    >
                      {tl("Item history")}
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "finder",
                        query: new URLSearchParams({
                          team: t.u,
                          ...(opp0Slug ? { vs: opp0Slug } : {}),
                          ...(p0Slug ? { player: p0Slug } : {}),
                          ...(p1Slug ? { vsplayer: p1Slug } : {}),
                          ...(heroChamp ? { champ: heroChamp } : {}),
                          ...(vsChamp ? { vschamp: vsChamp } : {}),
                          ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                          ...(pEv ? { event: pEv } : pPatch ? { patch: pPatch } : pYr ? { year: pYr } : {}),
                        }).toString(),
                      }}
                      className={heroLink}
                    >
                      {tl("Game finder")}
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "rankings",
                        query: new URLSearchParams({
                          q: [t.u, opp0Slug, ...rPlayers].filter(Boolean).join(","),
                          ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                        }).toString(),
                      }}
                      className={heroLink}
                    >
                      {tl("Power rankings")}
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "tiers",
                        query:
                          new URLSearchParams({
                            team: t.u,
                            ...(opp0Slug ? { vs: opp0Slug } : {}),
                            ...(p0Slug ? { player: p0Slug } : {}),
                            ...(p1Slug ? { vsplayer: p1Slug } : {}),
                            ...(pRole ? { role: pRole } : {}),
                            ...(t.rating?.league
                              ? {
                                  scope: resolveLeagueSlug(t.rating.league) || t.rating.league,
                                  league: resolveLeagueSlug(t.rating.league) || t.rating.league,
                                }
                              : {}),
                            ...(pEv ? { event: pEv } : pPatch ? { key: `p${pPatch}`, patch: pPatch } : pYr ? { key: `y${pYr}`, year: pYr } : {}),
                            ...(qChamps ? { q: qChamps } : {}),
                          }).toString() || undefined,
                      }}
                      className={heroLink}
                    >
                      {tl("Pro tier list")}
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "leaders",
                        query: new URLSearchParams({
                          q: [t.u, opp0Slug, ...rPlayers].filter(Boolean).join(","),
                          team: t.u,
                          ...(opp0Slug ? { vs: opp0Slug } : {}),
                          ...(p0Slug ? { player: p0Slug } : {}),
                          ...(p1Slug ? { vsplayer: p1Slug } : {}),
                          ...(pRole ? { role: pRole } : {}),
                          ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                          ...(heroChamp ? { champ: heroChamp } : {}),
                          ...(vsChamp ? { vschamp: vsChamp } : {}),
                          ...(pEv ? { event: pEv } : pYr ? { year: pYr } : {}),
                        }).toString(),
                      }}
                      className={heroLink}
                    >
                      {tl("Player leaderboards")}
                    </HubLink>
                    <PhotosLink q={t.name} className={heroLink} />
                    {/* its own calendar and results feed, while it still plays (the schedule only has current teams) */}
                    {!t.disbanded && Date.now() - Date.parse(t.to) < 180 * 86_400_000 && <FollowFeeds teams={[t.name]} />}
                    {matchingTheme && localTheme === DEFAULT_THEME && (
                      <button
                        type="button"
                        onClick={() => {
                          try {
                            sessionStorage.setItem("rw_theme_preview", matchingTheme);
                          } catch {}
                          setAppTheme(matchingTheme);
                        }}
                        className="inline-flex items-center gap-1 rounded-full border border-rw-accent/35 bg-rw-accent/10 px-2.5 py-0.5 text-[11px] font-medium text-rw-accent hover:bg-rw-accent/20 hover:border-rw-accent transition-colors"
                      >
                        <Palette className="w-3 h-3" />
                        {tl("Preview {team} theme", { team: t.name })}
                      </button>
                    )}
                    {matchingTheme && localTheme === matchingTheme && isPreviewed && (
                      <button
                        type="button"
                        onClick={() => {
                          try {
                            sessionStorage.removeItem("rw_theme_preview");
                          } catch {}
                          setAppTheme(DEFAULT_THEME);
                        }}
                        className="inline-flex items-center gap-1 rounded-full border border-rw-border bg-rw-surface px-2.5 py-0.5 text-[11px] font-medium text-rw-sub hover:text-rw-text hover:border-rw-accent/50 transition-colors"
                      >
                        <RotateCcw className="w-3 h-3" />
                        {tl("{team} theme · Reset", { team: t.name })}
                      </button>
                    )}
                  </div>
                </>
              );
            })()}
          </>
        }
        stats={
          overview
            ? [
                {
                  label: tl("Games"),
                  value: `${fmtNum(t.w)}–${fmtNum(t.g - t.w)}`,
                  sub: tl("{pct} win rate", { pct: winRate(t.w, t.g) }),
                  bar: t.g > 0 ? { split: [t.w, t.g - t.w] } : undefined,
                  to: {
                    kind: "finder",
                    query: (() => {
                      const opp0 = t.opps.map((o) => o.u || resolveTeamAlias(o.n) || prettySlug(o.n)).find((s) => s && s !== t.u);
                      const rP = [...new Set((activeRoster?.p || []).map((x) => x.u || resolvePlayerSlug(x.n)).filter(Boolean))].slice(0, 2);
                      const c0 = pChamp || (t.champs[0]?.c ? resolveChampSlug(t.champs[0].c) : "");
                      const c1 = t.champs.map((x) => resolveChampSlug(x.c)).find((s) => s && s !== c0);
                      return new URLSearchParams({
                        team: t.u,
                        ...(opp0 ? { vs: opp0 } : {}),
                        ...(rP[0] ? { player: rP[0] } : {}),
                        ...(rP[1] ? { vsplayer: rP[1] } : {}),
                        ...(c0 ? { champ: c0 } : {}),
                        ...(c1 ? { vschamp: c1 } : {}),
                        ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                        ...(pEv ? { event: pEv } : pPatch ? { patch: pPatch } : pYr ? { year: pYr } : {}),
                      }).toString();
                    })(),
                  } as HubRoute,
                },
                {
                  label: tl("Series"),
                  value: `${t.sw}–${t.sg - t.sw}`,
                  sub: tl("{pct} won", { pct: winRate(t.sw, t.sg) }),
                  bar: t.sg > 0 ? { split: [t.sw, t.sg - t.sw] } : undefined,
                  to: to("matches"),
                },
                t.rating
                  ? {
                      label: tl("Power ranking"),
                      value: `#${t.rating.rank ?? t.rating.lrank}`,
                      sub:
                        t.rating.rank != null
                          ? tl("#{lrank} in {league} · rating {r}", { lrank: t.rating.lrank, league: t.rating.league || "–", r: t.rating.r })
                          : tl("in {league} · rating {r}", { league: t.rating.league || "–", r: t.rating.r }),
                      to: {
                        kind: "rankings",
                        query: new URLSearchParams({
                          q: [
                            t.u,
                            t.opps.map((o) => o.u || resolveTeamAlias(o.n) || prettySlug(o.n)).find((s) => s && s !== t.u),
                            ...(activeRoster?.p || []).slice(0, 2).map((x) => x.u || resolvePlayerSlug(x.n)),
                          ]
                            .filter(Boolean)
                            .join(","),
                          ...(t.rating.rank == null && t.rating.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                        }).toString(),
                      } as HubRoute,
                      title: t.rh && t.rh.length > 1 ? tl("Rating over the last year") : undefined,
                      corner: t.rh && t.rh.length > 1 ? <Sparkline points={t.rh} width={64} height={20} /> : undefined,
                    }
                  : null,
                {
                  label: tl("Titles"),
                  value: t.titles.length,
                  sub:
                    worlds || msi || firstStand
                      ? [tl("{n} Worlds", { n: worlds }), tl("{n} MSI", { n: msi }), firstStand ? tl("{n} First Stand", { n: firstStand }) : ""].filter(Boolean).join(" · ")
                      : tl("finals won"),
                  to:
                    t.titles.length > 0
                      ? ({
                          kind: "titles",
                          query: `kind=All&q=${[
                            t.u,
                            t.opps.map((o) => o.u || resolveTeamAlias(o.n) || prettySlug(o.n)).find((s) => s && s !== t.u),
                            activeRoster?.p[0]?.u,
                          ]
                            .filter(Boolean)
                            .map((x) => encodeURIComponent(x!))
                            .join(",")}${pYr ? `&year=${encodeURIComponent(pYr)}` : ""}`,
                        } as HubRoute)
                      : to("history"),
                },
                t.earnings
                  ? { label: tl("Prize money"), value: fmtUsdShort(t.earnings), title: fmtUsd(t.earnings), sub: `${fmtUsd(t.earnings)} · ${tl("as listed in US dollars")}`, to: to("history") }
                  : null,
                { label: tl("Best streak"), value: t.bestStreak ? tl("{n} wins", { n: t.bestStreak.n }) : "–", sub: t.bestStreak ? fmtDate(t.bestStreak.date) : undefined, to: to("matches") },
                { label: tl("Avg game"), value: tl("{n} min", { n: t.avgMin }), to: to("stats") },
                t.kills != null ? { label: tl("Kills / game"), value: t.kills, sub: tl("{n} deaths", { n: t.deaths ?? 0 }), to: to("stats") } : null,
                t.obj ? { label: tl("Dragons / game"), value: t.obj.dragons, sub: tl("{n} barons", { n: t.obj.barons }), to: to("stats") } : null,
                t.sides && t.sides[0] + t.sides[2] > 0
                  ? {
                      label: tl("Blue / red side"),
                      value: `${winRate(t.sides[1], t.sides[0])} / ${winRate(t.sides[3], t.sides[2])}`,
                      sub: tl("{b} blue games · {r} red", { b: fmtNum(t.sides[0]), r: fmtNum(t.sides[2]) }),
                      bar: {
                        split: [t.sides[0] ? t.sides[1] / t.sides[0] : 0, t.sides[2] ? t.sides[3] / t.sides[2] : 0],
                        splitColors: ["bg-[#4a9eff]/85", "bg-rw-red/80"],
                      },
                      to: to("stats"),
                    }
                  : null,
                t.obj
                  ? {
                      label: tl("Gold diff / game"),
                      value: `${t.obj.golddiff >= 0 ? "+" : ""}${fmtNum(Math.round(t.obj.golddiff))}`,
                      sub: tl("{n} towers", { n: t.obj.towers }),
                      to: to("stats"),
                    }
                  : null,
              ]
            : undefined
        }
      />
      <PageTabs tabs={tabs} active={tab} to={to} attached />
      <div className="rw-page mt-3">
      {tab === "stats" && (
        <div className="rw-span space-y-3">
          <TeamPeriodStats
            slug={t.u}
            has2y={!!t.g2y}
            preferAll={!!t.disbanded || t.to.slice(0, 4) < String(new Date().getFullYear() - 1)}
            who={{ name: t.name, sub: [t.region, t.rating?.league].filter(Boolean).join(" · ") || undefined, code: t.codes[0], roster: t.roster[0]?.p }}
            query={routeQuery}
          />
          <TeamRanks slug={t.u} name={t.name} events={t.events} has2y={!!t.g2y} query={routeQuery} />
        </div>
      )}

      {overview && <NextMatch t={t} />}

      {/* the Overview leads with how the team is doing now (TV, 2026-10-28: pages in the order people want them):
          its next match, recent series and this year's roster, then storylines and titles.
          Side by side, each only as tall as it needs; a long recent list scrolls instead of leaving a gap beside By year */}
      {overview && (
      <div className="rw-span grid gap-3 md:grid-cols-2 md:items-start">
        <Section
          title={tl("Recent series")}
          right={
            recentHidden ? (
              <RevealButton onReveal={revealRecent} small />
            ) : (
              <span className="flex flex-wrap items-center gap-2">
                {(() => {
                  const rOppSlug = t.recent[0]?.opp
                    ? t.opps.find((o) => o.n === t.recent[0].opp)?.u || resolveTeamAlias(t.recent[0].opp) || prettySlug(t.recent[0].opp)
                    : t.opps.map((o) => o.u || resolveTeamAlias(o.n) || prettySlug(o.n)).find((s) => s && s !== t.u);
                  const rYr = t.recent[0]?.date && /^\d{4}/.test(t.recent[0].date) ? t.recent[0].date.slice(0, 4) : undefined;
                  const c0Slug = t.champs[0]?.c ? resolveChampSlug(t.champs[0].c) : undefined;
                  const c1Slug = t.champs.map((x) => resolveChampSlug(x.c)).find((s) => s && s !== c0Slug);
                  const qChamps = [c0Slug, c1Slug].filter(Boolean).join(",");
                  const yrRoster = (rYr ? t.roster.find((r) => r.y === rYr) : undefined) || activeRoster || t.roster[0];
                  const rPlayers = [...new Set((yrRoster?.p || []).map((x) => x.u || resolvePlayerSlug(x.n)).filter(Boolean))].slice(0, 2);
                  const p0Slug = rPlayers[0];
                  const p1Slug = rPlayers[1];
                  return (
                    <>
                      {rOppSlug && (
                        <>
                          <HubLink
                            to={{
                              kind: "prep",
                              a: t.u,
                              b: rOppSlug,
                              period: rYr ? `y${rYr}` : undefined,
                            }}
                            className="text-[11px] text-rw-accent hover:underline"
                          >
                            {tl("Match prep")} →
                          </HubLink>
                          <HubLink
                            to={{
                              kind: "draft",
                              query: `teams=${encodeURIComponent(t.u)},${encodeURIComponent(rOppSlug)}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}${qChamps ? `&champ=${encodeURIComponent(qChamps)}` : ""}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${rYr ? `&p=y${rYr}` : ""}`,
                            }}
                            className="text-[11px] text-rw-accent hover:underline"
                          >
                            {tl("Draft board")} →
                          </HubLink>
                          <HubLink
                            to={{
                              kind: "compare",
                              mode: "team",
                              a: t.u,
                              b: rOppSlug,
                              period: rYr ? `y${rYr}` : undefined,
                            }}
                            className="text-[11px] text-rw-accent hover:underline"
                          >
                            {tl("Compare")} →
                          </HubLink>
                        </>
                      )}
                      {c0Slug && (
                        <HubLink
                          to={{
                            kind: "counters",
                            query: `champ=${encodeURIComponent(c0Slug)}${c1Slug ? `&vs=${encodeURIComponent(c1Slug)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}&team=${encodeURIComponent(t.u)}${rOppSlug ? `&vsteam=${encodeURIComponent(rOppSlug)}` : ""}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${rYr ? `&patch=y${encodeURIComponent(rYr)}&year=${encodeURIComponent(rYr)}` : ""}`,
                          }}
                          className="text-[11px] text-rw-accent hover:underline"
                        >
                          {tl("Counters")} →
                        </HubLink>
                      )}
                      <HubLink
                        to={{
                          kind: "items",
                          query: new URLSearchParams({
                            team: t.u,
                            ...(rOppSlug ? { vs: rOppSlug } : {}),
                            ...(p0Slug ? { player: p0Slug } : {}),
                            ...(p1Slug ? { vsplayer: p1Slug } : {}),
                            ...(c0Slug ? { champ: c0Slug } : {}),
                            ...(c1Slug ? { vschamp: c1Slug } : {}),
                            ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                            ...(rYr ? { year: rYr } : {}),
                          }).toString(),
                        }}
                        className="text-[11px] text-rw-accent hover:underline"
                      >
                        {tl("Item history")} →
                      </HubLink>
                      <HubLink
                        to={{
                          kind: "finder",
                          query: new URLSearchParams({
                            team: t.u,
                            ...(rOppSlug ? { vs: rOppSlug } : {}),
                            ...(p0Slug ? { player: p0Slug } : {}),
                            ...(p1Slug ? { vsplayer: p1Slug } : {}),
                            ...(c0Slug ? { champ: c0Slug } : {}),
                            ...(c1Slug ? { vschamp: c1Slug } : {}),
                            ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                            ...(rYr ? { year: rYr } : {}),
                          }).toString(),
                        }}
                        className="text-[11px] text-rw-accent hover:underline"
                      >
                        {tl("Game finder")} →
                      </HubLink>
                      <HubLink
                        to={{
                          kind: "rankings",
                          query: new URLSearchParams({
                            q: [t.u, rOppSlug, ...rPlayers].filter(Boolean).join(","),
                            ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                          }).toString(),
                        }}
                        className="text-[11px] text-rw-accent hover:underline"
                      >
                        {tl("Power rankings")} →
                      </HubLink>
                      <HubLink
                        to={{
                          kind: "tiers",
                          query:
                            new URLSearchParams({
                              team: t.u,
                              ...(rOppSlug ? { vs: rOppSlug } : {}),
                              ...(p0Slug ? { player: p0Slug } : {}),
                              ...(p1Slug ? { vsplayer: p1Slug } : {}),
                              ...(t.rating?.league
                                ? {
                                    scope: resolveLeagueSlug(t.rating.league) || t.rating.league,
                                    league: resolveLeagueSlug(t.rating.league) || t.rating.league,
                                  }
                                : {}),
                              ...(qChamps ? { q: qChamps } : {}),
                              ...(rYr ? { key: `y${rYr}`, year: rYr } : {}),
                            }).toString() || undefined,
                        }}
                        className="text-[11px] text-rw-accent hover:underline"
                      >
                        {tl("Pro tier list")} →
                      </HubLink>
                      <HubLink
                        to={{
                          kind: "leaders",
                          query: new URLSearchParams({
                            q: [t.u, rOppSlug, ...rPlayers].filter(Boolean).join(","),
                            team: t.u,
                            ...(rOppSlug ? { vs: rOppSlug } : {}),
                            ...(p0Slug ? { player: p0Slug } : {}),
                            ...(p1Slug ? { vsplayer: p1Slug } : {}),
                            ...(c0Slug ? { champ: c0Slug } : {}),
                            ...(c1Slug ? { vschamp: c1Slug } : {}),
                            ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                            ...(rYr ? { year: rYr } : {}),
                          }).toString(),
                        }}
                        className="text-[11px] text-rw-accent hover:underline"
                      >
                        {tl("Player leaderboards")} →
                      </HubLink>
                    </>
                  );
                })()}
                <SectionCard
                  section={tl("Recent series")}
                  name={t.name}
                  rows={() =>
                    t.recent.map((r, idx) => ({
                      rank: idx + 1,
                      win: r.us > r.them,
                      team: r.opp,
                      label: `${r.us}-${r.them} vs ${r.opp}`,
                      sub: r.en,
                      value: fmtDate(r.date, false),
                    }))
                  }
                />
              </span>
            )
          }
        >
          {recentHidden ? (
            <p className="text-[11px] text-rw-muted italic">{tl("Hidden while spoiler mode is on.")}</p>
          ) : (
            <>
            {t.recent.some((r) => r.r != null) && (
              <div className="flex justify-end text-[10px] text-rw-muted pr-[4.5rem]" title={tl("Series rating: mostly its best game, then its other games")}>
                {tl("Series rating")}
              </div>
            )}
            <ul className="text-xs space-y-1 md:max-h-[24rem] md:overflow-y-auto md:pr-1">
              {t.recent.map((r, i) => (
                <li key={i} className="flex justify-between gap-2 min-w-0">
                  <span className="inline-flex items-center gap-1.5 truncate min-w-0">
                    {r.g ? (
                      <HubLink
                        to={{ kind: "match", slug: r.g }}
                        className={`shrink-0 hover:underline ${r.us > r.them ? "text-rw-teal font-bold" : "text-rw-red font-bold"}`}
                      >
                        {r.us > r.them ? tc("short result", "W") : tc("short result", "L")} {r.us}-{r.them}
                      </HubLink>
                    ) : (
                      <span className={`shrink-0 ${r.us > r.them ? "text-rw-teal font-bold" : "text-rw-red font-bold"}`}>
                        {r.us > r.them ? tc("short result", "W") : tc("short result", "L")} {r.us}-{r.them}
                      </span>
                    )}
                    <HubLink
                      to={{
                        kind: "compare",
                        mode: "team",
                        a: t.u,
                        b: t.opps.find((o) => o.n === r.opp)?.u || resolveTeamAlias(r.opp) || prettySlug(r.opp),
                        period: /^\d{4}/.test(r.date) ? `y${r.date.slice(0, 4)}` : undefined,
                      }}
                      className="text-rw-muted hover:text-rw-accent hover:underline shrink-0"
                      title={tl("Compare {a} and {b}", { a: t.name, b: r.opp })}
                    >
                      vs
                    </HubLink>
                    {(() => {
                      const rOppSlug = t.opps.find((o) => o.n === r.opp)?.u || resolveTeamAlias(r.opp) || prettySlug(r.opp);
                      return (
                        <>
                          <HubLink
                            to={{
                              kind: "team",
                              slug: rOppSlug,
                            }}
                            className="shrink-0 hover:opacity-80"
                            title={r.opp}
                          >
                            <TeamLogo name={r.opp} size={15} />
                          </HubLink>
                          <TeamLink
                            name={r.opp}
                            u={rOppSlug}
                            className="truncate"
                          />
                          <span className="text-rw-muted truncate">
                            · <EventLink name={r.en} u={r.e} className="text-rw-muted hover:text-rw-accent hover:underline" />
                          </span>
                        </>
                      );
                    })()}
                  </span>
                  <span className="text-rw-muted shrink-0 flex items-center gap-2">
                    {r.r != null &&
                      (r.g ? (
                        <HubLink
                          to={{ kind: "match", slug: r.g }}
                          className={`tabular-nums font-semibold hover:underline ${ratingTextClass(r.r)}`}
                          title={tl("Series rating")}
                        >
                          {r.r.toFixed(0)}
                        </HubLink>
                      ) : (
                        <span className={`tabular-nums font-semibold ${ratingTextClass(r.r)}`} title={tl("Series rating")}>
                          {r.r.toFixed(0)}
                        </span>
                      ))}
                    {r.g ? (
                      <HubLink to={{ kind: "match", slug: r.g }} className="hover:text-rw-text hover:underline">
                        {fmtDate(r.date, false)}
                      </HubLink>
                    ) : (
                      fmtDate(r.date, false)
                    )}
                  </span>
                </li>
              ))}
            </ul>
            </>
          )}
        </Section>

        <Section
          title={tl("By year")}
          right={
            <span className="flex flex-wrap items-center gap-2">
              {(() => {
                const latestYrRow = latestYearRow(t.years);
                const latestYr = latestYrRow?.y != null ? String(latestYrRow.y) : undefined;
                const oppSlug = t.opps.map((o) => o.u || resolveTeamAlias(o.n) || prettySlug(o.n)).find((s) => s && s !== t.u);
                const c0Slug = t.champs[0]?.c ? resolveChampSlug(t.champs[0].c) : undefined;
                const c1Slug = t.champs.map((x) => resolveChampSlug(x.c)).find((s) => s && s !== c0Slug);
                const qChamps = [c0Slug, c1Slug].filter(Boolean).join(",");
                const yrRoster = (latestYr ? t.roster.find((r) => r.y === latestYr) : undefined) || activeRoster || t.roster[0];
                const rPlayers = [...new Set((yrRoster?.p || []).map((x) => x.u || resolvePlayerSlug(x.n)).filter(Boolean))].slice(0, 2);
                const p0Slug = rPlayers[0];
                const p1Slug = rPlayers[1];
                return (
                  <>
                    <HubLink
                      to={{ kind: "prep", a: t.u, ...(oppSlug ? { b: oppSlug } : {}), ...(latestYr ? { period: `y${latestYr}` } : {}) }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Match prep")} →
                    </HubLink>
                    <HubLink
                      to={{ kind: "compare", mode: "team", a: t.u, ...(oppSlug ? { b: oppSlug } : {}), ...(latestYr ? { period: `y${latestYr}` } : {}) }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Compare")} →
                    </HubLink>
                    {c0Slug && (
                      <HubLink
                        to={{
                          kind: "counters",
                          query: `champ=${encodeURIComponent(c0Slug)}${c1Slug ? `&vs=${encodeURIComponent(c1Slug)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}&team=${encodeURIComponent(t.u)}${oppSlug ? `&vsteam=${encodeURIComponent(oppSlug)}` : ""}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${latestYr ? `&patch=y${encodeURIComponent(latestYr)}&year=${encodeURIComponent(latestYr)}` : ""}`,
                        }}
                        className="text-[11px] text-rw-accent hover:underline"
                      >
                        {tl("Counters")} →
                      </HubLink>
                    )}
                    <HubLink
                      to={{
                        kind: "titles",
                        query: new URLSearchParams({
                          kind: "All",
                          q: [t.u, oppSlug, ...rPlayers].filter(Boolean).join(","),
                          ...(latestYr ? { year: latestYr } : {}),
                        }).toString(),
                      }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Titles")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "draft",
                        query: `teams=${encodeURIComponent(t.u)}${oppSlug ? `,${encodeURIComponent(oppSlug)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}${qChamps ? `&champ=${encodeURIComponent(qChamps)}` : ""}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${latestYr ? `&p=y${encodeURIComponent(latestYr)}` : ""}`,
                      }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Draft board")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "items",
                        query: new URLSearchParams({
                          team: t.u,
                          ...(oppSlug ? { vs: oppSlug } : {}),
                          ...(p0Slug ? { player: p0Slug } : {}),
                          ...(p1Slug ? { vsplayer: p1Slug } : {}),
                          ...(c0Slug ? { champ: c0Slug } : {}),
                          ...(c1Slug ? { vschamp: c1Slug } : {}),
                          ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                          ...(latestYr ? { year: latestYr } : {}),
                        }).toString(),
                      }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Item history")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "finder",
                        query: new URLSearchParams({
                          team: t.u,
                          ...(oppSlug ? { vs: oppSlug } : {}),
                          ...(p0Slug ? { player: p0Slug } : {}),
                          ...(p1Slug ? { vsplayer: p1Slug } : {}),
                          ...(c0Slug ? { champ: c0Slug } : {}),
                          ...(c1Slug ? { vschamp: c1Slug } : {}),
                          ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                          ...(latestYr ? { year: latestYr } : {}),
                        }).toString(),
                      }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Game finder")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "rankings",
                        query: new URLSearchParams({
                          q: [t.u, oppSlug, ...rPlayers].filter(Boolean).join(","),
                          ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                        }).toString(),
                      }}
                      className="text-[11px] text-rw-sub hover:text-rw-accent hover:underline"
                    >
                      {tl("Power rankings")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "tiers",
                        query:
                          new URLSearchParams({
                            team: t.u,
                            ...(oppSlug ? { vs: oppSlug } : {}),
                            ...(p0Slug ? { player: p0Slug } : {}),
                            ...(p1Slug ? { vsplayer: p1Slug } : {}),
                            ...(t.rating?.league
                              ? {
                                  scope: resolveLeagueSlug(t.rating.league) || t.rating.league,
                                  league: resolveLeagueSlug(t.rating.league) || t.rating.league,
                                }
                              : {}),
                            ...(qChamps ? { q: qChamps } : {}),
                            ...(latestYr ? { key: `y${latestYr}`, year: latestYr } : {}),
                          }).toString() || undefined,
                      }}
                      className="text-[11px] text-rw-sub hover:text-rw-accent hover:underline"
                    >
                      {tl("Pro tier list")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "leaders",
                        query: new URLSearchParams({
                          q: [t.u, oppSlug, ...rPlayers].filter(Boolean).join(","),
                          team: t.u,
                          ...(oppSlug ? { vs: oppSlug } : {}),
                          ...(p0Slug ? { player: p0Slug } : {}),
                          ...(p1Slug ? { vsplayer: p1Slug } : {}),
                          ...(c0Slug ? { champ: c0Slug } : {}),
                          ...(c1Slug ? { vschamp: c1Slug } : {}),
                          ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                          ...(latestYr ? { year: latestYr } : {}),
                        }).toString(),
                      }}
                      className="text-[11px] text-rw-sub hover:text-rw-accent hover:underline"
                    >
                      {tl("Player leaderboards")} →
                    </HubLink>
                  </>
                );
              })()}
              <SectionCard
                section={tl("By year")}
                name={t.name}
                sub={cardSub}
                rows={() =>
                  [...t.years].reverse().map((y, idx) => ({
                    rank: idx + 1,
                    team: y.as || t.name,
                    label: y.as !== t.name ? `${y.y} · ${y.as}` : y.y,
                    sub: `${y.w}-${y.g - y.w}`,
                    value: winRate(y.w, y.g),
                    win: y.g ? y.w / y.g >= 0.5 : undefined,
                  }))
                }
              />
            </span>
          }
        >
          <STable className="w-full text-xs">
            <thead>
              <tr>
                <th className={th}>{tl("Year")}</th>
                <th className={th}>{tl("Record")}</th>
                <th className={th}>{tl("Win %")}</th>
              </tr>
            </thead>
            <tbody>
              {(() => {
                const maxYrG = Math.max(1, ...t.years.map((x) => x.g));
                const yrOpp0Slug = t.opps.map((o) => o.u || resolveTeamAlias(o.n) || prettySlug(o.n)).find((s) => s && s !== t.u);
                const yrC0Slug = t.champs[0]?.c ? resolveChampSlug(t.champs[0].c) : "";
                const yrC1Slug = t.champs.map((x) => resolveChampSlug(x.c)).find((s) => s && s !== yrC0Slug) || "";
                return t.years.map((y) => {
                  const yRoster = t.roster.find((r) => r.y === y.y) || t.roster[0];
                  const yP0Slug = yRoster?.p[0]?.u || "";
                  const yP1Slug = yRoster?.p.map((x) => x.u).find((s) => s && s !== yP0Slug) || "";
                  const yrRowQ = new URLSearchParams({
                    p: `y${y.y}`,
                    ...(yrOpp0Slug ? { vs: yrOpp0Slug, q: yrOpp0Slug } : {}),
                    ...(yP0Slug ? { player: yP0Slug } : {}),
                    ...(yP1Slug ? { vsplayer: yP1Slug } : {}),
                    ...(yrC0Slug ? { champ: yrC0Slug } : {}),
                    ...(yrC1Slug ? { vschamp: yrC1Slug } : {}),
                  }).toString();
                  return (
                  <tr key={y.y} className="border-t border-rw-border hover:bg-rw-raised/50">
                    <td className={`${td} text-rw-text`} data-sort={y.y}>
                      <HubLink to={{ kind: "team", slug: t.u, tab: "stats", query: yrRowQ }} className="hover:text-rw-accent hover:underline font-medium">
                        {y.y}
                      </HubLink>
                      {y.as !== t.name && (
                        <>
                          {" "}
                          <HubLink
                            to={{ kind: "team", slug: t.u, tab: "stats", query: yrRowQ }}
                            className="text-rw-muted text-[10px] hover:text-rw-accent hover:underline"
                          >
                            {tl("as {name}", { name: y.as })}
                          </HubLink>
                        </>
                      )}
                    </td>
                    <td className={`${td} text-rw-sub`} data-sort={y.g}>
                      <HubLink to={{ kind: "team", slug: t.u, tab: "stats", query: yrRowQ }} className="inline-flex items-center gap-1.5 hover:text-rw-accent hover:underline tabular-nums">
                        <span className="w-8 h-1.5 bg-rw-bg rounded-full overflow-hidden hidden sm:inline-block shrink-0">
                          <span className="block h-full bg-rw-accent/70 rounded-full" style={{ width: `${Math.max(6, Math.round((y.g / maxYrG) * 100))}%` }} />
                        </span>
                        <span>{y.w}-{y.g - y.w}</span>
                      </HubLink>
                    </td>
                    <td className={`${td} text-rw-sub`} data-sort={y.g ? y.w / y.g : 0}>
                      <HubLink to={{ kind: "team", slug: t.u, tab: "stats", query: yrRowQ }} className="inline-flex hover:opacity-85">
                        <WinBar w={y.w} g={y.g} />
                      </HubLink>
                    </td>
                  </tr>
                  );
                });
              })()}
            </tbody>
          </STable>
        </Section>
      </div>
      )}

      {overview && <div className="rw-span">{rosterSection}</div>}

      {overview && (
        <div className="rw-span">
          <TeamPlaystyleOverview t={t} />
        </div>
      )}

      {overview && <TeamFormAndSideCard t={t} cardSub={cardSub} />}

      {overview && t.opps.length > 0 && (
        <div className="rw-span">
          <TeamOpponentsChart teamSlug={t.u} teamName={t.name} opps={t.opps} cardSub={cardSub} compact />
        </div>
      )}

      {overview && (
        <OwnStorylines
          notes={t.notes}
          spoilerKey={`notes:team:${t.u}`}
          share={`${t.u}-storylines`}
          who={{
            kind: "team",
            slug: t.u,
            team: t.name,
            opp: t.opps.map((o) => o.u || resolveTeamAlias(o.n) || prettySlug(o.n)).find((s) => s && s !== t.u),
            player: (activeRoster || t.roster[0])?.p[0]?.u || undefined,
            vsPlayer: (activeRoster || t.roster[0])?.p[1]?.u || undefined,
          }}
        />
      )}

      {overview && t.titles.length > 0 && (
        <Section
          title={tl("Titles")}
          right={
            <span className="flex flex-wrap items-center gap-2">
              {(() => {
                const topTitle = t.titles[0];
                const titleYr = topTitle?.date && /^\d{4}/.test(topTitle.date) ? topTitle.date.slice(0, 4) : undefined;
                const oppSlug =
                  (topTitle?.l ? t.opps.find((o) => o.n === topTitle.l)?.u || resolveTeamAlias(topTitle.l) || prettySlug(topTitle.l) : undefined) ||
                  t.opps.map((o) => o.u || resolveTeamAlias(o.n) || prettySlug(o.n)).find((s) => s && s !== t.u);
                const c0Slug = t.champs[0]?.c ? resolveChampSlug(t.champs[0].c) : undefined;
                const c1Slug = t.champs.map((x) => resolveChampSlug(x.c)).find((s) => s && s !== c0Slug);
                const qChamps = [c0Slug, c1Slug].filter(Boolean).join(",");
                const yrRoster = (titleYr ? t.roster.find((r) => r.y === titleYr) : undefined) || activeRoster || t.roster[0];
                const rPlayers = [...new Set((yrRoster?.p || []).map((x) => x.u || resolvePlayerSlug(x.n)).filter(Boolean))].slice(0, 2);
                const p0Slug = rPlayers[0];
                const p1Slug = rPlayers[1];
                return (
                  <>
                    <HubLink
                      to={{ kind: "prep", a: t.u, ...(oppSlug ? { b: oppSlug } : {}), ...(titleYr ? { period: `y${titleYr}` } : {}) }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Match prep")} →
                    </HubLink>
                    <HubLink
                      to={{ kind: "compare", mode: "team", a: t.u, ...(oppSlug ? { b: oppSlug } : {}), ...(titleYr ? { period: `y${titleYr}` } : {}) }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Compare")} →
                    </HubLink>
                    {c0Slug && (
                      <HubLink
                        to={{
                          kind: "counters",
                          query: new URLSearchParams({
                            champ: c0Slug,
                            ...(c1Slug ? { vs: c1Slug } : {}),
                            ...(p0Slug ? { player: p0Slug } : {}),
                            ...(p1Slug ? { vsplayer: p1Slug } : {}),
                            team: t.u,
                            ...(oppSlug ? { vsteam: oppSlug } : {}),
                            ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                            ...(topTitle?.e ? { event: topTitle.e } : {}),
                            ...(titleYr ? { patch: `y${titleYr}`, year: titleYr } : {}),
                          }).toString(),
                        }}
                        className="text-[11px] text-rw-accent hover:underline"
                      >
                        {tl("Counters")} →
                      </HubLink>
                    )}
                    <HubLink
                      to={{
                        kind: "draft",
                        query: `teams=${encodeURIComponent(t.u)}${oppSlug ? `,${encodeURIComponent(oppSlug)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}${qChamps ? `&champ=${encodeURIComponent(qChamps)}` : ""}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${titleYr ? `&p=y${encodeURIComponent(titleYr)}` : ""}`,
                      }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Draft board")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "titles",
                        query: new URLSearchParams({
                          kind: "All",
                          q: [t.u, oppSlug, ...rPlayers].filter(Boolean).join(","),
                          ...(titleYr ? { year: titleYr } : {}),
                        }).toString(),
                      }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Titles")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "tournaments",
                        ...(titleYr ? { year: titleYr } : {}),
                        query: new URLSearchParams({
                          q: [t.u, oppSlug, ...rPlayers].filter(Boolean).join(","),
                        }).toString(),
                      }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Tournaments")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "rankings",
                        query: new URLSearchParams({
                          q: [t.u, oppSlug, ...rPlayers].filter(Boolean).join(","),
                          ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                        }).toString(),
                      }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Power rankings")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "items",
                        query: new URLSearchParams({
                          team: t.u,
                          ...(oppSlug ? { vs: oppSlug } : {}),
                          ...(p0Slug ? { player: p0Slug } : {}),
                          ...(p1Slug ? { vsplayer: p1Slug } : {}),
                          ...(c0Slug ? { champ: c0Slug } : {}),
                          ...(c1Slug ? { vschamp: c1Slug } : {}),
                          ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                          ...(topTitle?.e ? { event: topTitle.e } : titleYr ? { year: titleYr } : {}),
                        }).toString(),
                      }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Item history")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "finder",
                        query: new URLSearchParams({
                          team: t.u,
                          ...(oppSlug ? { vs: oppSlug } : {}),
                          ...(p0Slug ? { player: p0Slug } : {}),
                          ...(p1Slug ? { vsplayer: p1Slug } : {}),
                          ...(c0Slug ? { champ: c0Slug } : {}),
                          ...(c1Slug ? { vschamp: c1Slug } : {}),
                          ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                          ...(topTitle?.e ? { event: topTitle.e } : titleYr ? { year: titleYr } : {}),
                        }).toString(),
                      }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Game finder")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "tiers",
                        query:
                          new URLSearchParams({
                            team: t.u,
                            ...(oppSlug ? { vs: oppSlug } : {}),
                            ...(p0Slug ? { player: p0Slug } : {}),
                            ...(p1Slug ? { vsplayer: p1Slug } : {}),
                            ...(t.rating?.league
                              ? {
                                  scope: resolveLeagueSlug(t.rating.league) || t.rating.league,
                                  league: resolveLeagueSlug(t.rating.league) || t.rating.league,
                                }
                              : {}),
                            ...(qChamps ? { q: qChamps } : {}),
                            ...(topTitle?.e ? { event: topTitle.e } : {}),
                            ...(titleYr ? { key: `y${titleYr}`, year: titleYr } : {}),
                          }).toString() || undefined,
                      }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Pro tier list")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "leaders",
                        query: new URLSearchParams({
                          q: [t.u, oppSlug, ...rPlayers].filter(Boolean).join(","),
                          team: t.u,
                          ...(oppSlug ? { vs: oppSlug } : {}),
                          ...(p0Slug ? { player: p0Slug } : {}),
                          ...(p1Slug ? { vsplayer: p1Slug } : {}),
                          ...(c0Slug ? { champ: c0Slug } : {}),
                          ...(c1Slug ? { vschamp: c1Slug } : {}),
                          ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                          ...(topTitle?.e ? { event: topTitle.e } : titleYr ? { year: titleYr } : {}),
                        }).toString(),
                      }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Player leaderboards")} →
                    </HubLink>
                  </>
                );
              })()}
              <SectionCard
                section={tl("Titles")}
                name={t.name}
                sub={tl("{n} titles", { n: t.titles.length })}
                rows={() =>
                  t.titles.map((x, idx) => ({
                    rank: idx + 1,
                    team: x.as || t.name,
                    label: eventTitle(x.t),
                    sub: `${x.score} vs ${x.l}`,
                    value: x.date.slice(0, 4),
                    win: true,
                  }))
                }
              />
            </span>
          }
        >
          <ul className="text-xs space-y-1">
            {t.titles.map((x) => {
              const lSlug = t.opps.find((o) => o.n === x.l)?.u || resolveTeamAlias(x.l) || prettySlug(x.l);
              const tAsStatsQ = `p=y${encodeURIComponent(x.date.slice(0, 4))}`;
              return (
              <li key={x.t + x.date} className="flex justify-between gap-2">
                <span className="text-rw-text min-w-0 truncate">
                  <Trophy className={`w-3 h-3 inline mr-1 ${x.kind === "Worlds" ? "text-rw-accent" : "text-rw-muted"}`} />
                  <EventLink name={eventTitle(x.t)} u={x.e} />
                  {x.as !== t.name && (
                    <span className="text-rw-muted">
                      {" ("}
                      <HubLink
                        to={{ kind: "team", slug: t.u, tab: "stats", query: tAsStatsQ }}
                        className="hover:text-rw-accent hover:underline"
                      >
                        {tl("as {name}", { name: x.as })}
                      </HubLink>
                      {")"}
                    </span>
                  )}
                </span>
                <span className="text-rw-muted shrink-0 inline-flex items-center gap-1.5">
                  {x.e ? (
                    <EventLink name={x.score} u={x.e} className="tabular-nums font-semibold text-rw-text hover:text-rw-accent hover:underline" />
                  ) : (
                    <span className="tabular-nums">{x.score}</span>
                  )}
                  <HubLink
                    to={{
                      kind: "compare",
                      mode: "team",
                      a: t.u,
                      b: lSlug,
                      period: x.e ? `e:${x.e}` : /^\d{4}/.test(x.date) ? `y${x.date.slice(0, 4)}` : undefined,
                    }}
                    className="hover:text-rw-accent hover:underline"
                    title={tl("Compare")}
                  >
                    vs
                  </HubLink>
                  <HubLink
                    to={{
                      kind: "team",
                      slug: lSlug,
                    }}
                    className="shrink-0 hover:opacity-80"
                    title={x.l}
                  >
                    <TeamLogo name={x.l} size={14} />
                  </HubLink>
                  <TeamLink
                    name={x.l}
                    u={lSlug}
                  />
                </span>
              </li>
              );
            })}
          </ul>
        </Section>
      )}

      {tab === "history" && t.events.length > 0 && (
        <Section
          title={tl("Tournaments")}
          right={
            <span className="flex flex-wrap items-center gap-2">
              {(t.events.length > 8 || Boolean(eventSearch.trim())) && (
                <input
                  type="search"
                  value={eventSearch}
                  onChange={(e) => {
                    userTypedEventRef.current = true;
                    setEventSearch(e.target.value);
                  }}
                  placeholder={tl("Filter by opponent or tournament…")}
                  aria-label={tl("Filter by opponent or tournament…")}
                  className={`${select} w-44`}
                />
              )}
              {!eventTerms.length && t.events.length > 15 && (
                <button type="button" onClick={() => setAllEvents((v) => !v)} className="text-[11px] text-rw-accent hover:underline">
                  {allEvents ? tl("Show fewer") : tl("Show all {n}", { n: t.events.length })}
                </button>
              )}
              {(() => {
                const topEv = filteredEvents[0] || t.events[0];
                const evYr = topEv?.date && /^\d{4}/.test(topEv.date) ? topEv.date.slice(0, 4) : undefined;
                const oneEv = eventTerms.length && filteredEvents.length === 1 && filteredEvents[0].e ? filteredEvents[0].e : undefined;
                const evPeriod = oneEv ? `e:${oneEv}` : evYr ? `y${evYr}` : undefined;
                const oppSlug = t.opps.map((o) => o.u || resolveTeamAlias(o.n) || prettySlug(o.n)).find((s) => s && s !== t.u);
                const c0Slug = t.champs[0]?.c ? resolveChampSlug(t.champs[0].c) : undefined;
                const c1Slug = t.champs.map((x) => resolveChampSlug(x.c)).find((s) => s && s !== c0Slug);
                const qChamps = [c0Slug, c1Slug].filter(Boolean).join(",");
                const yrRoster = (evYr ? t.roster.find((r) => r.y === evYr) : undefined) || activeRoster || t.roster[0];
                const rPlayers = [...new Set((yrRoster?.p || []).map((x) => x.u || resolvePlayerSlug(x.n)).filter(Boolean))].slice(0, 2);
                const p0Slug = rPlayers[0];
                const p1Slug = rPlayers[1];
                return (
                  <>
                    <HubLink
                      to={{ kind: "prep", a: t.u, ...(oppSlug ? { b: oppSlug } : {}), ...(evPeriod ? { period: evPeriod } : {}) }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Match prep")} →
                    </HubLink>
                    <HubLink
                      to={{ kind: "compare", mode: "team", a: t.u, ...(oppSlug ? { b: oppSlug } : {}), ...(evPeriod ? { period: evPeriod } : {}) }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Compare")} →
                    </HubLink>
                    {c0Slug && (
                      <HubLink
                        to={{
                          kind: "counters",
                          query: new URLSearchParams({
                            champ: c0Slug,
                            ...(c1Slug ? { vs: c1Slug } : {}),
                            ...(p0Slug ? { player: p0Slug } : {}),
                            ...(p1Slug ? { vsplayer: p1Slug } : {}),
                            team: t.u,
                            ...(oppSlug ? { vsteam: oppSlug } : {}),
                            ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                            ...(oneEv ? { event: oneEv } : {}),
                            ...(evYr ? { patch: `y${evYr}`, year: evYr } : {}),
                          }).toString(),
                        }}
                        className="text-[11px] text-rw-accent hover:underline"
                      >
                        {tl("Counters")} →
                      </HubLink>
                    )}
                    <HubLink
                      to={{
                        kind: "titles",
                        query: new URLSearchParams({
                          kind: "All",
                          q: [t.u, oppSlug, ...rPlayers].filter(Boolean).join(","),
                          ...(evYr ? { year: evYr } : {}),
                        }).toString(),
                      }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Titles")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "draft",
                        query: `teams=${encodeURIComponent(t.u)}${oppSlug ? `,${encodeURIComponent(oppSlug)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}${qChamps ? `&champ=${encodeURIComponent(qChamps)}` : ""}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${evPeriod ? `&p=${encodeURIComponent(evPeriod)}` : ""}`,
                      }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Draft board")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "rankings",
                        query: new URLSearchParams({
                          q: [t.u, oppSlug, ...rPlayers].filter(Boolean).join(","),
                          ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                        }).toString(),
                      }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Power rankings")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "items",
                        query: new URLSearchParams({
                          team: t.u,
                          ...(oppSlug ? { vs: oppSlug } : {}),
                          ...(p0Slug ? { player: p0Slug } : {}),
                          ...(p1Slug ? { vsplayer: p1Slug } : {}),
                          ...(c0Slug ? { champ: c0Slug } : {}),
                          ...(c1Slug ? { vschamp: c1Slug } : {}),
                          ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                          ...(oneEv ? { event: oneEv } : evYr ? { year: evYr } : {}),
                        }).toString(),
                      }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Item history")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "finder",
                        query: new URLSearchParams({
                          team: t.u,
                          ...(oppSlug ? { vs: oppSlug } : {}),
                          ...(p0Slug ? { player: p0Slug } : {}),
                          ...(p1Slug ? { vsplayer: p1Slug } : {}),
                          ...(c0Slug ? { champ: c0Slug } : {}),
                          ...(c1Slug ? { vschamp: c1Slug } : {}),
                          ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                          ...(oneEv ? { event: oneEv } : evYr ? { year: evYr } : {}),
                        }).toString(),
                      }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Game finder")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "tiers",
                        query:
                          new URLSearchParams({
                            team: t.u,
                            ...(oppSlug ? { vs: oppSlug } : {}),
                            ...(p0Slug ? { player: p0Slug } : {}),
                            ...(p1Slug ? { vsplayer: p1Slug } : {}),
                            ...(t.rating?.league
                              ? {
                                  scope: resolveLeagueSlug(t.rating.league) || t.rating.league,
                                  league: resolveLeagueSlug(t.rating.league) || t.rating.league,
                                }
                              : {}),
                            ...(qChamps ? { q: qChamps } : {}),
                            ...(oneEv ? { event: oneEv } : {}),
                            ...(evYr ? { key: `y${evYr}`, year: evYr } : {}),
                          }).toString() || undefined,
                      }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Pro tier list")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "leaders",
                        query: new URLSearchParams({
                          q: [t.u, oppSlug, ...rPlayers].filter(Boolean).join(","),
                          team: t.u,
                          ...(oppSlug ? { vs: oppSlug } : {}),
                          ...(p0Slug ? { player: p0Slug } : {}),
                          ...(p1Slug ? { vsplayer: p1Slug } : {}),
                          ...(c0Slug ? { champ: c0Slug } : {}),
                          ...(c1Slug ? { vschamp: c1Slug } : {}),
                          ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                          ...(oneEv ? { event: oneEv } : evYr ? { year: evYr } : {}),
                        }).toString(),
                      }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Player leaderboards")} →
                    </HubLink>
                  </>
                );
              })()}
              <SectionCard
                section={tl("Tournaments")}
                name={t.name}
                rows={() =>
                  filteredEvents
                    .filter((x) => !hiddenCheck(`team-event:${x.e}`, x.date))
                    .map((x, idx) => ({
                      rank: idx + 1,
                      team: x.as || t.name,
                      label: x.en,
                      sub: tl("Series {s} · games {g}", { s: `${x.sw}-${x.sg - x.sw}`, g: `${x.w}-${x.g - x.w}` }),
                      value: x.pl ? tl("Place {p}", { p: x.pl }) : undefined,
                      win: x.g ? x.w / x.g >= 0.5 : undefined,
                    }))
                }
              />
            </span>
          }
        >
          <div className="overflow-x-auto">
            <STable className="w-full text-xs">
              <thead>
                <tr>
                  <th className={th}>{tl("Tournament")}</th>
                  <th className={th}>{tl("Place")}</th>
                  <th className={th}>{tl("Series")}</th>
                  <th className={th}>{tl("Games")}</th>
                  <th className={th}>{tl("Prize")}</th>
                </tr>
              </thead>
              <tbody>
                {events.map((x) => (
                  <EventRow key={x.e} x={x} t={t} />
                ))}
              </tbody>
            </STable>
          </div>
        </Section>
      )}

      {tab === "matches" && (
        <TeamSeriesArchive
          slug={t.u}
          teamName={t.name}
          initialQ={qParam}
          initialYear={yParam || undefined}
          period={pParam || undefined}
        />
      )}

      {tab === "history" && rosterSection}

      {tab === "matches" && (
        <div className="rw-span">
          <TeamOpponentsChart teamSlug={t.u} teamName={t.name} opps={t.opps} cardSub={tl("Most games against")} />
        </div>
      )}

      {tab === "champions" && (
        <TeamChampionsTab
          t={t}
          initialPeriod={pParam || (rosterYear && rosterYear !== t.roster[0]?.y ? `y${rosterYear}` : "all")}
          initialChamp={urlParams.get("champ")}
          initialSearch={qParam}
          asParam={asParam}
          urlVsTeam={pVsTeam}
          urlPlayer={pPlayer}
          urlVsPlayer={pVsPlayer}
          urlVsChamp={pVsChamp}
          urlRole={pRole}
          to={to}
        />
      )}
      </div>
    </div>
  );
};

const ROLE_NAMES = ["Top", "Jungle", "Mid", "Bot", "Support"];

const TeamChampionsTab: React.FC<{
  t: HubTeam;
  initialPeriod: PeriodKey;
  initialChamp?: string | null;
  initialSearch?: string;
  asParam?: string;
  urlVsTeam?: string;
  urlPlayer?: string;
  urlVsPlayer?: string;
  urlVsChamp?: string;
  urlRole?: string;
  to: (k: string) => HubRoute;
}> = ({ t, initialPeriod, initialChamp, initialSearch = "", asParam, urlVsTeam, urlPlayer, urlVsPlayer, urlVsChamp, urlRole, to }) => {
  const [period, setPeriod] = useState<PeriodKey>(initialPeriod || "all");
  const [selectedChamp, setSelectedChamp] = useState<string | null>(initialChamp || null);
  useEffect(() => {
    setSelectedChamp(initialChamp || null);
  }, [initialChamp]);
  useEffect(() => {
    setPeriod(initialPeriod || "all");
  }, [initialPeriod]);

  const syncUrl = (nextChamp: string | null, nextPeriod: PeriodKey) => {
    const q = new URLSearchParams();
    if (asParam) q.set("as", asParam);
    if (nextPeriod && nextPeriod !== "all") q.set("p", nextPeriod);
    if (nextChamp) q.set("champ", nextChamp);
    if (urlVsChamp && (!nextChamp || urlVsChamp !== resolveChampSlug(nextChamp))) q.set("vschamp", urlVsChamp);
    if (urlPlayer) q.set("player", urlPlayer);
    if (urlVsPlayer) q.set("vsplayer", urlVsPlayer);
    if (urlVsTeam) q.set("vs", urlVsTeam);
    if (urlRole) q.set("role", urlRole);
    if (initialSearch) q.set("q", initialSearch);
    const qs = q.toString();
    navigateHub({ kind: "team", slug: t.u, tab: "champions", ...(qs ? { query: qs } : {}) }, { replace: true });
  };

  const pickChamp = (c: string | null) => {
    setSelectedChamp(c);
    syncUrl(c, period);
    if (c) window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const pickPeriod = (p: PeriodKey) => {
    setPeriod(p);
    syncUrl(selectedChamp, p);
  };

  const log = useLoad(() => loadTeamGames(t.u), [t.u]);
  const options = useMemo(() => (log.data ? periodOptions(log.data.map(teamRowRef)) : []), [log.data]);
  const agg = useMemo(() => {
    if (!log.data || period === "all") return null;
    const rows = inPeriod(log.data, period, teamRowRef);
    return teamAgg(rows);
  }, [log.data, period]);
  const champs = agg ? agg.picks.map(([c, g, w]) => ({ c, g, w })) : t.champs;
  const bans = agg ? agg.bans.map(([c, g]) => ({ c, g })) : t.bans;
  const bansVs = agg ? agg.bansVs.map(([c, g]) => ({ c, g })) : t.bansVs || [];
  const validInitialSearch = useMemo(() => {
    const rawTerms = initialSearch
      .split(/[,|]+|\s+vs\.?\s+|\s+v\s+/i)
      .map((x) => normText(x))
      .filter(Boolean);
    if (!rawTerms.length) return "";
    const matching = rawTerms.filter((term) => champs.some((c) => matchesChampSearch(c.c, term)));
    return matching.join(", ");
  }, [initialSearch, champs]);
  const [search, setSearch] = useState(validInitialSearch);
  const userTypedRef = useRef(false);
  useEffect(() => {
    if (!userTypedRef.current) {
      setSearch(validInitialSearch);
    }
  }, [validInitialSearch]);
  const terms = useMemo(
    () =>
      search
        .split(/[,|]+|\s+vs\.?\s+|\s+v\s+/i)
        .map((x) => normText(x))
        .filter(Boolean),
    [search],
  );
  const matchesChamp = (c: string) => {
    if (!terms.length) return true;
    return terms.some((term) => matchesChampSearch(c, term));
  };
  const shownChamps = useMemo(() => (terms.length ? champs.filter((c) => matchesChamp(c.c)) : champs), [champs, terms]);
  const shownBans = useMemo(() => (terms.length ? bans.filter((c) => matchesChamp(c.c)) : bans), [bans, terms]);
  const shownBansVs = useMemo(() => (terms.length ? bansVs.filter((c) => matchesChamp(c.c)) : bansVs), [bansVs, terms]);
  const maxPickG = Math.max(1, ...champs.map((c) => c.g));
  const maxBanG = Math.max(1, ...bans.map((c) => c.g));
  const maxBanVsG = Math.max(1, ...bansVs.map((c) => c.g));
  return (
    <div className="rw-span space-y-3">
      {options.length > 0 && (
        <div className={`${card} !py-2 flex flex-wrap items-center justify-between gap-2 text-xs`}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-rw-sub font-semibold">{tl("Stats for")}</span>
            <QuickPeriods options={options} value={period} onChange={pickPeriod} />
          </div>
          <PeriodPicker options={options} value={period} onChange={pickPeriod} />
        </div>
      )}
      {selectedChamp && (
        <TeamChampGames
          t={t}
          rows={log.data}
          loading={log.loading}
          champ={selectedChamp}
          period={period}
          allChamps={champs}
          onSelectChamp={pickChamp}
          onClose={() => pickChamp(null)}
        />
      )}
      <div className="grid gap-3 md:grid-cols-2">
        <Section
          title={tl("Most picked champions")}
          right={
            <span className="flex flex-wrap items-center gap-2">
              {(champs.length >= 12 || Boolean(search.trim())) && (
                <input
                  type="search"
                  value={search}
                  onChange={(e) => {
                    userTypedRef.current = true;
                    setSearch(e.target.value);
                  }}
                  placeholder={tl("Search champions…")}
                  aria-label={tl("Search champions…")}
                  className={`${select} w-36`}
                />
              )}
              {shownChamps.length >= 1 && (() => {
                const opp0Slug = t.opps.map((o) => o.u || resolveTeamAlias(o.n) || prettySlug(o.n)).find((s) => s && s !== t.u);
                const c0Slug = resolveChampSlug(shownChamps[0].c);
                const c1Slug = [...shownChamps, ...champs].map((x) => resolveChampSlug(x.c)).find((s) => s && s !== c0Slug);
                const qChamps = [c0Slug, c1Slug].filter(Boolean).join(",");
                const yrRoster = (/^y\d{4}$/.test(period) ? t.roster.find((r) => r.y === period.slice(1)) : undefined) || t.roster[0];
                const rPlayers = [...new Set((yrRoster?.p || []).map((x) => x.u || resolvePlayerSlug(x.n)).filter(Boolean))].slice(0, 2);
                const p0Slug = rPlayers[0];
                const p1Slug = rPlayers[1];
                return (
                <>
                  <HubLink
                    to={{
                      kind: "counters",
                      query: `champ=${encodeURIComponent(c0Slug)}${c1Slug ? `&vs=${encodeURIComponent(c1Slug)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}&team=${encodeURIComponent(t.u)}${opp0Slug ? `&vsteam=${encodeURIComponent(opp0Slug)}` : ""}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${/^y\d{4}$/.test(period) ? `&patch=${encodeURIComponent(period)}&year=${encodeURIComponent(period.slice(1))}` : period.startsWith("p:") ? `&patch=${encodeURIComponent(period.slice(2))}` : period.startsWith("e:") ? `&event=${encodeURIComponent(resolveEventSlug(period.slice(2)))}` : ""}`,
                    }}
                    className="text-[11px] text-rw-accent hover:underline"
                  >
                    {tl("Counters")} →
                  </HubLink>
                  <HubLink
                    to={{ kind: "prep", a: t.u, ...(opp0Slug ? { b: opp0Slug } : {}), ...(period !== "all" ? { period } : {}) }}
                    className="text-[11px] text-rw-accent hover:underline"
                  >
                    {tl("Match prep")} →
                  </HubLink>
                  <HubLink
                    to={{ kind: "compare", mode: "team", a: t.u, ...(opp0Slug ? { b: opp0Slug } : {}), ...(period !== "all" ? { period } : {}) }}
                    className="text-[11px] text-rw-accent hover:underline"
                  >
                    {tl("Compare")} →
                  </HubLink>
                  <HubLink
                    to={{
                      kind: "items",
                      query: `team=${encodeURIComponent(t.u)}${opp0Slug ? `&vs=${encodeURIComponent(opp0Slug)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}&champ=${encodeURIComponent(c0Slug)}${c1Slug ? `&vschamp=${encodeURIComponent(c1Slug)}` : ""}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${/^y\d{4}$/.test(period) ? `&year=${encodeURIComponent(period.slice(1))}` : period.startsWith("e:") ? `&event=${encodeURIComponent(resolveEventSlug(period.slice(2)))}` : period.startsWith("p:") ? `&patch=${encodeURIComponent(period.slice(2))}` : ""}`,
                    }}
                    className="text-[11px] text-rw-accent hover:underline"
                  >
                    {tl("Item history")} →
                  </HubLink>
                  <HubLink
                    to={{
                      kind: "draft",
                      query: `teams=${encodeURIComponent(t.u)}${opp0Slug ? `,${encodeURIComponent(opp0Slug)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${period !== "all" ? `&p=${encodeURIComponent(period)}` : ""}&champ=${encodeURIComponent(qChamps)}`,
                    }}
                    className="text-[11px] text-rw-accent hover:underline"
                  >
                    {tl("Draft board")} →
                  </HubLink>
                  <HubLink
                    to={{
                      kind: "tiers",
                      query: new URLSearchParams({
                        team: t.u,
                        ...(opp0Slug ? { vs: opp0Slug } : {}),
                        ...(p0Slug ? { player: p0Slug } : {}),
                        ...(p1Slug ? { vsplayer: p1Slug } : {}),
                        ...(t.rating?.league
                          ? {
                              scope: resolveLeagueSlug(t.rating.league) || t.rating.league,
                              league: resolveLeagueSlug(t.rating.league) || t.rating.league,
                            }
                          : {}),
                        ...(/^y\d{4}$/.test(period)
                          ? { key: period, year: period.slice(1) }
                          : period.startsWith("p:")
                            ? { key: `p${period.slice(2)}`, patch: period.slice(2) }
                            : period.startsWith("e:")
                              ? { event: resolveEventSlug(period.slice(2)) }
                              : {}),
                        q: qChamps,
                      }).toString(),
                    }}
                    className="text-[11px] text-rw-accent hover:underline"
                  >
                    {tl("Pro tier list")} →
                  </HubLink>
                  <HubLink
                    to={{
                      kind: "finder",
                      query: `team=${encodeURIComponent(t.u)}${opp0Slug ? `&vs=${encodeURIComponent(opp0Slug)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}&champ=${encodeURIComponent(c0Slug)}${c1Slug ? `&vschamp=${encodeURIComponent(c1Slug)}` : ""}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${/^y\d{4}$/.test(period) ? `&year=${encodeURIComponent(period.slice(1))}` : period.startsWith("e:") ? `&event=${encodeURIComponent(resolveEventSlug(period.slice(2)))}` : period.startsWith("p:") ? `&patch=${encodeURIComponent(period.slice(2))}` : ""}`,
                    }}
                    className="text-[11px] text-rw-accent hover:underline"
                  >
                    {tl("Game finder")} →
                  </HubLink>
                  <HubLink
                    to={{
                      kind: "rankings",
                      query: new URLSearchParams({
                        q: [t.u, opp0Slug, ...rPlayers].filter(Boolean).join(","),
                        ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                      }).toString(),
                    }}
                    className="text-[11px] text-rw-accent hover:underline"
                  >
                    {tl("Power rankings")} →
                  </HubLink>
                  <HubLink
                    to={{
                      kind: "leaders",
                      query: new URLSearchParams({
                        q: [t.u, opp0Slug, ...rPlayers].filter(Boolean).join(","),
                        team: t.u,
                        ...(opp0Slug ? { vs: opp0Slug } : {}),
                        ...(p0Slug ? { player: p0Slug } : {}),
                        ...(p1Slug ? { vsplayer: p1Slug } : {}),
                        ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                        champ: c0Slug,
                        ...(c1Slug ? { vschamp: c1Slug } : {}),
                        ...(/^y\d{4}$/.test(period)
                          ? { year: period.slice(1) }
                          : period.startsWith("e:")
                            ? { event: resolveEventSlug(period.slice(2)) }
                            : {}),
                      }).toString(),
                    }}
                    className="text-[11px] text-rw-accent hover:underline"
                  >
                    {tl("Player leaderboards")} →
                  </HubLink>
                </>
                );
              })()}
              <SectionCard
                section={tl("Most picked champions")}
                name={t.name}
                rows={() =>
                  shownChamps.map((c, idx) => ({
                    rank: idx + 1,
                    champ: c.c,
                    team: t.name,
                    label: champName(c.c),
                    sub: tl("{n} games", { n: c.g }),
                    value: winRate(c.w, c.g),
                    win: c.g ? c.w / c.g >= 0.5 : undefined,
                  }))
                }
              />
            </span>
          }
        >
          <ul className="text-xs grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1">
            {shownChamps.map((c) => {
              const isSel = Boolean(selectedChamp && sameChamp(selectedChamp, c.c));
              const good = c.g > 0 && c.w / c.g >= 0.5;
              return (
                <li
                  key={c.c}
                  className={`flex items-center justify-between gap-1.5 min-w-0 rounded px-1 py-0.5 transition-colors ${
                    isSel ? "bg-rw-accent/15 ring-1 ring-rw-accent/50" : "hover:bg-rw-raised/60"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => pickChamp(c.c)}
                    className="flex items-center gap-1.5 min-w-0 text-left hover:text-rw-accent truncate"
                    title={tl("Every game on {champ}", { champ: champName(c.c) })}
                  >
                    <ChampIcon name={c.c} size={16} />
                    <span className="truncate font-medium text-rw-text">{champName(c.c)}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => pickChamp(c.c)}
                    className="inline-flex items-center gap-1.5 text-rw-sub hover:text-rw-accent shrink-0 tabular-nums"
                    title={tl("Every game on {champ}", { champ: champName(c.c) })}
                  >
                    <span className="w-8 h-1.5 bg-rw-bg rounded-full overflow-hidden hidden lg:inline-block shrink-0">
                      <span className="block h-full bg-rw-teal/75 rounded-full" style={{ width: `${Math.max(8, Math.round((c.g / maxPickG) * 100))}%` }} />
                    </span>
                    <span>{c.g}</span>
                    <span className="text-rw-muted">·</span>
                    <span className={`w-9 text-right ${good ? "text-rw-teal font-semibold" : "text-rw-red"}`}>{winRate(c.w, c.g)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </Section>
        <Section
          title={tl("Most banned by them")}
          right={
            <span className="flex flex-wrap items-center gap-2">
              {shownBans.length >= 1 && (() => {
                const opp0Slug = t.opps.map((o) => o.u || resolveTeamAlias(o.n) || prettySlug(o.n)).find((s) => s && s !== t.u);
                const b0Slug = resolveChampSlug(shownBans[0].c);
                const b1Slug = [...shownBans, ...bans].map((x) => resolveChampSlug(x.c)).find((s) => s && s !== b0Slug);
                const qBans = [b0Slug, b1Slug].filter(Boolean).join(",");
                const yrRoster = (/^y\d{4}$/.test(period) ? t.roster.find((r) => r.y === period.slice(1)) : undefined) || t.roster[0];
                const rPlayers = [...new Set((yrRoster?.p || []).map((x) => x.u || resolvePlayerSlug(x.n)).filter(Boolean))].slice(0, 2);
                const p0Slug = rPlayers[0];
                const p1Slug = rPlayers[1];
                return (
                <>
                  <HubLink
                    to={{ kind: "prep", a: t.u, ...(opp0Slug ? { b: opp0Slug } : {}), ...(period !== "all" ? { period } : {}) }}
                    className="text-[11px] text-rw-accent hover:underline"
                  >
                    {tl("Match prep")} →
                  </HubLink>
                  <HubLink
                    to={{ kind: "compare", mode: "team", a: t.u, ...(opp0Slug ? { b: opp0Slug } : {}), ...(period !== "all" ? { period } : {}) }}
                    className="text-[11px] text-rw-accent hover:underline"
                  >
                    {tl("Compare")} →
                  </HubLink>
                  <HubLink
                    to={{
                      kind: "counters",
                      query: `champ=${encodeURIComponent(b0Slug)}${b1Slug ? `&vs=${encodeURIComponent(b1Slug)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}&team=${encodeURIComponent(t.u)}${opp0Slug ? `&vsteam=${encodeURIComponent(opp0Slug)}` : ""}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${/^y\d{4}$/.test(period) ? `&patch=${encodeURIComponent(period)}&year=${encodeURIComponent(period.slice(1))}` : period.startsWith("p:") ? `&patch=${encodeURIComponent(period.slice(2))}` : period.startsWith("e:") ? `&event=${encodeURIComponent(resolveEventSlug(period.slice(2)))}` : ""}`,
                    }}
                    className="text-[11px] text-rw-accent hover:underline"
                  >
                    {tl("Counters")} →
                  </HubLink>
                  <HubLink
                    to={{
                      kind: "draft",
                      query: `teams=${encodeURIComponent(t.u)}${opp0Slug ? `,${encodeURIComponent(opp0Slug)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${period !== "all" ? `&p=${encodeURIComponent(period)}` : ""}&champ=${encodeURIComponent(qBans)}`,
                    }}
                    className="text-[11px] text-rw-accent hover:underline"
                  >
                    {tl("Draft board")} →
                  </HubLink>
                  <HubLink
                    to={{
                      kind: "items",
                      query: `team=${encodeURIComponent(t.u)}${opp0Slug ? `&vs=${encodeURIComponent(opp0Slug)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}&champ=${encodeURIComponent(b0Slug)}${b1Slug ? `&vschamp=${encodeURIComponent(b1Slug)}` : ""}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${/^y\d{4}$/.test(period) ? `&year=${encodeURIComponent(period.slice(1))}` : period.startsWith("e:") ? `&event=${encodeURIComponent(resolveEventSlug(period.slice(2)))}` : period.startsWith("p:") ? `&patch=${encodeURIComponent(period.slice(2))}` : ""}`,
                    }}
                    className="text-[11px] text-rw-sub hover:text-rw-accent hover:underline"
                  >
                    {tl("Item history")} →
                  </HubLink>
                  <HubLink
                    to={{
                      kind: "tiers",
                      query: new URLSearchParams({
                        team: t.u,
                        ...(opp0Slug ? { vs: opp0Slug } : {}),
                        ...(p0Slug ? { player: p0Slug } : {}),
                        ...(p1Slug ? { vsplayer: p1Slug } : {}),
                        ...(t.rating?.league
                          ? {
                              scope: resolveLeagueSlug(t.rating.league) || t.rating.league,
                              league: resolveLeagueSlug(t.rating.league) || t.rating.league,
                            }
                          : {}),
                        ...(/^y\d{4}$/.test(period)
                          ? { key: period, year: period.slice(1) }
                          : period.startsWith("p:")
                            ? { key: `p${period.slice(2)}`, patch: period.slice(2) }
                            : period.startsWith("e:")
                              ? { event: resolveEventSlug(period.slice(2)) }
                              : {}),
                        q: qBans,
                      }).toString(),
                    }}
                    className="text-[11px] text-rw-sub hover:text-rw-accent hover:underline"
                  >
                    {tl("Pro tier list")} →
                  </HubLink>
                  <HubLink
                    to={{
                      kind: "finder",
                      query: `team=${encodeURIComponent(t.u)}${opp0Slug ? `&vs=${encodeURIComponent(opp0Slug)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}&ban=${encodeURIComponent(b0Slug)}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${/^y\d{4}$/.test(period) ? `&year=${encodeURIComponent(period.slice(1))}` : period.startsWith("e:") ? `&event=${encodeURIComponent(resolveEventSlug(period.slice(2)))}` : period.startsWith("p:") ? `&patch=${encodeURIComponent(period.slice(2))}` : ""}`,
                    }}
                    className="text-[11px] text-rw-sub hover:text-rw-accent hover:underline"
                  >
                    {tl("Game finder")} →
                  </HubLink>
                  <HubLink
                    to={{
                      kind: "rankings",
                      query: new URLSearchParams({
                        q: [t.u, opp0Slug, ...rPlayers].filter(Boolean).join(","),
                        ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                      }).toString(),
                    }}
                    className="text-[11px] text-rw-sub hover:text-rw-accent hover:underline"
                  >
                    {tl("Power rankings")} →
                  </HubLink>
                  <HubLink
                    to={{
                      kind: "leaders",
                      query: new URLSearchParams({
                        q: [t.u, opp0Slug, ...rPlayers].filter(Boolean).join(","),
                        team: t.u,
                        ...(opp0Slug ? { vs: opp0Slug } : {}),
                        ...(p0Slug ? { player: p0Slug } : {}),
                        ...(p1Slug ? { vsplayer: p1Slug } : {}),
                        ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                        champ: b0Slug,
                        ...(b1Slug ? { vschamp: b1Slug } : {}),
                        ...(/^y\d{4}$/.test(period)
                          ? { year: period.slice(1) }
                          : period.startsWith("e:")
                            ? { event: resolveEventSlug(period.slice(2)) }
                            : {}),
                      }).toString(),
                    }}
                    className="text-[11px] text-rw-sub hover:text-rw-accent hover:underline"
                  >
                    {tl("Player leaderboards")} →
                  </HubLink>
                </>
                );
              })()}
              <SectionCard
                section={tl("Most banned by them")}
                name={t.name}
                rows={() => shownBans.map((c, idx) => ({ rank: idx + 1, champ: c.c, team: t.name, label: champName(c.c), value: String(c.g) }))}
              />
            </span>
          }
        >
          <ul className="text-xs grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1">
            {shownBans.map((c) => {
              const isSel = Boolean(selectedChamp && sameChamp(selectedChamp, c.c));
              return (
                <li
                  key={c.c}
                  className={`flex items-center justify-between gap-1.5 min-w-0 rounded px-1 py-0.5 transition-colors ${
                    isSel ? "bg-rw-accent/15 ring-1 ring-rw-accent/50" : "hover:bg-rw-raised/60"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => pickChamp(c.c)}
                    className="flex items-center gap-1.5 min-w-0 text-left hover:text-rw-accent truncate"
                  >
                    <ChampIcon name={c.c} size={16} />
                    <span className="truncate text-rw-text">{champName(c.c)}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => pickChamp(c.c)}
                    className="inline-flex items-center gap-1.5 text-rw-muted hover:text-rw-accent shrink-0 tabular-nums"
                  >
                    <span className="w-8 h-1.5 bg-rw-bg rounded-full overflow-hidden hidden lg:inline-block shrink-0">
                      <span className="block h-full bg-rw-accent/65 rounded-full" style={{ width: `${Math.max(8, Math.round((c.g / maxBanG) * 100))}%` }} />
                    </span>
                    <span className="w-5 text-right">{c.g}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </Section>
        {bansVs.length > 0 && (
          <Section
            title={tl("Most banned against them")}
            right={
              <span className="flex flex-wrap items-center gap-2">
                {shownBansVs.length >= 1 && (() => {
                  const opp0Slug = t.opps.map((o) => o.u || resolveTeamAlias(o.n) || prettySlug(o.n)).find((s) => s && s !== t.u);
                  const bv0Slug = resolveChampSlug(shownBansVs[0].c);
                  const bv1Slug = [...shownBansVs, ...bansVs].map((x) => resolveChampSlug(x.c)).find((s) => s && s !== bv0Slug);
                  const qBansVs = [bv0Slug, bv1Slug].filter(Boolean).join(",");
                  const yrRoster = (/^y\d{4}$/.test(period) ? t.roster.find((r) => r.y === period.slice(1)) : undefined) || t.roster[0];
                  const rPlayers = [...new Set((yrRoster?.p || []).map((x) => x.u || resolvePlayerSlug(x.n)).filter(Boolean))].slice(0, 2);
                  const p0Slug = rPlayers[0];
                  const p1Slug = rPlayers[1];
                  return (
                  <>
                    <HubLink
                      to={{ kind: "prep", a: t.u, ...(opp0Slug ? { b: opp0Slug } : {}), ...(period !== "all" ? { period } : {}) }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Match prep")} →
                    </HubLink>
                    <HubLink
                      to={{ kind: "compare", mode: "team", a: t.u, ...(opp0Slug ? { b: opp0Slug } : {}), ...(period !== "all" ? { period } : {}) }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Compare")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "counters",
                        query: `champ=${encodeURIComponent(bv0Slug)}${bv1Slug ? `&vs=${encodeURIComponent(bv1Slug)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}&team=${encodeURIComponent(t.u)}${opp0Slug ? `&vsteam=${encodeURIComponent(opp0Slug)}` : ""}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${/^y\d{4}$/.test(period) ? `&patch=${encodeURIComponent(period)}&year=${encodeURIComponent(period.slice(1))}` : period.startsWith("p:") ? `&patch=${encodeURIComponent(period.slice(2))}` : period.startsWith("e:") ? `&event=${encodeURIComponent(resolveEventSlug(period.slice(2)))}` : ""}`,
                      }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Counters")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "draft",
                        query: `teams=${encodeURIComponent(t.u)}${opp0Slug ? `,${encodeURIComponent(opp0Slug)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${period !== "all" ? `&p=${encodeURIComponent(period)}` : ""}&champ=${encodeURIComponent(qBansVs)}`,
                      }}
                      className="text-[11px] text-rw-accent hover:underline"
                    >
                      {tl("Draft board")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "items",
                        query: `team=${encodeURIComponent(t.u)}${opp0Slug ? `&vs=${encodeURIComponent(opp0Slug)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}&champ=${encodeURIComponent(bv0Slug)}${bv1Slug ? `&vschamp=${encodeURIComponent(bv1Slug)}` : ""}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${/^y\d{4}$/.test(period) ? `&year=${encodeURIComponent(period.slice(1))}` : period.startsWith("e:") ? `&event=${encodeURIComponent(resolveEventSlug(period.slice(2)))}` : period.startsWith("p:") ? `&patch=${encodeURIComponent(period.slice(2))}` : ""}`,
                      }}
                      className="text-[11px] text-rw-sub hover:text-rw-accent hover:underline"
                    >
                      {tl("Item history")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "tiers",
                        query: new URLSearchParams({
                          team: t.u,
                          ...(opp0Slug ? { vs: opp0Slug } : {}),
                          ...(p0Slug ? { player: p0Slug } : {}),
                          ...(p1Slug ? { vsplayer: p1Slug } : {}),
                          ...(t.rating?.league
                            ? {
                                scope: resolveLeagueSlug(t.rating.league) || t.rating.league,
                                league: resolveLeagueSlug(t.rating.league) || t.rating.league,
                              }
                            : {}),
                          ...(/^y\d{4}$/.test(period)
                            ? { key: period, year: period.slice(1) }
                            : period.startsWith("p:")
                              ? { key: `p${period.slice(2)}`, patch: period.slice(2) }
                              : period.startsWith("e:")
                                ? { event: resolveEventSlug(period.slice(2)) }
                                : {}),
                          q: qBansVs,
                        }).toString(),
                      }}
                      className="text-[11px] text-rw-sub hover:text-rw-accent hover:underline"
                    >
                      {tl("Pro tier list")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "finder",
                        query: `team=${encodeURIComponent(t.u)}${opp0Slug ? `&vs=${encodeURIComponent(opp0Slug)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}&ban=${encodeURIComponent(bv0Slug)}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${/^y\d{4}$/.test(period) ? `&year=${encodeURIComponent(period.slice(1))}` : period.startsWith("e:") ? `&event=${encodeURIComponent(resolveEventSlug(period.slice(2)))}` : period.startsWith("p:") ? `&patch=${encodeURIComponent(period.slice(2))}` : ""}`,
                      }}
                      className="text-[11px] text-rw-sub hover:text-rw-accent hover:underline"
                    >
                      {tl("Game finder")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "rankings",
                        query: new URLSearchParams({
                          q: [t.u, opp0Slug, ...rPlayers].filter(Boolean).join(","),
                          ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                        }).toString(),
                      }}
                      className="text-[11px] text-rw-sub hover:text-rw-accent hover:underline"
                    >
                      {tl("Power rankings")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "leaders",
                        query: new URLSearchParams({
                          q: [t.u, opp0Slug, ...rPlayers].filter(Boolean).join(","),
                          team: t.u,
                          ...(opp0Slug ? { vs: opp0Slug } : {}),
                          ...(p0Slug ? { player: p0Slug } : {}),
                          ...(p1Slug ? { vsplayer: p1Slug } : {}),
                          ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                          champ: bv0Slug,
                          ...(bv1Slug ? { vschamp: bv1Slug } : {}),
                          ...(/^y\d{4}$/.test(period)
                            ? { year: period.slice(1) }
                            : period.startsWith("e:")
                              ? { event: resolveEventSlug(period.slice(2)) }
                              : {}),
                        }).toString(),
                      }}
                      className="text-[11px] text-rw-sub hover:text-rw-accent hover:underline"
                    >
                      {tl("Player leaderboards")} →
                    </HubLink>
                  </>
                  );
                })()}
                <SectionCard
                  section={tl("Most banned against them")}
                  name={t.name}
                  rows={() => shownBansVs.map((c, idx) => ({ rank: idx + 1, champ: c.c, team: t.name, label: champName(c.c), value: String(c.g) }))}
                />
              </span>
            }
          >
            <ul className="text-xs grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1">
              {shownBansVs.map((c) => {
                const isSel = Boolean(selectedChamp && sameChamp(selectedChamp, c.c));
                return (
                  <li
                    key={c.c}
                    className={`flex items-center justify-between gap-1.5 min-w-0 rounded px-1 py-0.5 transition-colors ${
                      isSel ? "bg-rw-accent/15 ring-1 ring-rw-accent/50" : "hover:bg-rw-raised/60"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => pickChamp(c.c)}
                      className="flex items-center gap-1.5 min-w-0 text-left hover:text-rw-accent truncate"
                    >
                      <ChampIcon name={c.c} size={16} />
                      <span className="truncate text-rw-text">{champName(c.c)}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => pickChamp(c.c)}
                      className="inline-flex items-center gap-1.5 text-rw-muted hover:text-rw-accent shrink-0 tabular-nums"
                    >
                      <span className="w-8 h-1.5 bg-rw-bg rounded-full overflow-hidden hidden lg:inline-block shrink-0">
                        <span className="block h-full bg-rw-red/70 rounded-full" style={{ width: `${Math.max(8, Math.round((c.g / maxBanVsG) * 100))}%` }} />
                      </span>
                      <span className="w-5 text-right">{c.g}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </Section>
        )}
        <p className="text-[11px] text-rw-muted md:col-span-2">
          {tl("Every game since {year}.", { year: t.from.slice(0, 4) })}{" "}
          <HubLink to={to("stats")} className="text-rw-accent hover:underline">
            {tl("Draft tendencies for any period are under Stats.")}
          </HubLink>
        </p>
      </div>
    </div>
  );
};

/**
 * Dedicated Team + Champion view (/team/<slug>/champions?champ=<Champ>): shows the team's record, side split,
 * lane & team gold diff at 15, bans, which players on the team played that champion, top draft partners,
 * and every game the team played on that champion.
 */
const TeamChampGames: React.FC<{
  t: HubTeam;
  rows: TeamGameRow[] | null | undefined;
  loading: boolean;
  champ: string;
  period: PeriodKey;
  allChamps: { c: string; g: number; w: number }[];
  onSelectChamp: (c: string) => void;
  onClose: () => void;
}> = ({ t, rows, loading, champ, period, allChamps, onSelectChamp, onClose }) => {
  const [year, setYear] = useState("all");
  const [sideFilter, setSideFilter] = useState<"all" | "b" | "r">("all");
  const [playerFilter, setPlayerFilter] = useState("all");
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(25);

  useEffect(() => {
    setPlayerFilter("all");
    setQ("");
    setLimit(25);
  }, [champ]);

  useEffect(() => {
    if (/^y\d{4}$/.test(period)) setYear(period.slice(1));
    else setYear("all");
  }, [period]);

  const canonical = useMemo(() => {
    const hit =
      t.champs.find((x) => sameChamp(x.c, champ))?.c ||
      t.bans.find((x) => sameChamp(x.c, champ))?.c ||
      (t.bansVs || []).find((x) => sameChamp(x.c, champ))?.c;
    return hit || champ;
  }, [t, champ]);

  const periodRows = useMemo(() => {
    if (!rows) return [];
    return period === "all" ? rows : inPeriod(rows, period, teamRowRef);
  }, [rows, period]);

  const pickEntries = useMemo(() => {
    const out: { r: TeamGameRow; idx: number; roleIdx: number | null; gd15: number | null }[] = [];
    for (const r of periodRows) {
      const picks = r[20] || [];
      const idx = picks.findIndex((c) => sameChamp(c, canonical));
      if (idx >= 0) {
        const roleIdx = r[22]?.[idx] != null && r[22]![idx] >= 0 ? r[22]![idx] : null;
        const gd15 = r[24]?.[idx] ?? null;
        out.push({ r, idx, roleIdx, gd15 });
      }
    }
    return out;
  }, [periodRows, canonical]);

  // Identify candidate roster players who played in the years & roles where this champion was picked, and load their logs
  // so we can show exact player records and per-game K/D/A.
  const candidatePlayers = useMemo(() => {
    const years = new Set(pickEntries.map((x) => x.r[0].slice(0, 4)));
    const roles = new Set(pickEntries.map((x) => (x.roleIdx != null ? ROLE_NAMES[x.roleIdx] : "")).filter(Boolean));
    const map = new Map<string, { n: string; u: string; r: string }>();
    for (const ry of t.roster) {
      if (years.size > 0 && !years.has(ry.y)) continue;
      for (const p of ry.p) {
        if (!p.u) continue;
        if (roles.size === 0 || roles.has(p.r)) {
          if (!map.has(p.u)) map.set(p.u, { n: p.n, u: p.u, r: p.r });
        }
      }
    }
    return [...map.values()].slice(0, 30);
  }, [t.roster, pickEntries]);

  const [playerLogs, setPlayerLogs] = useState<Record<string, PlayerGameRow[]>>({});
  useEffect(() => {
    let alive = true;
    for (const p of candidatePlayers) {
      if (playerLogs[p.u] !== undefined) continue;
      loadPlayerGames(p.u)
        .then((g) => {
          if (alive) setPlayerLogs((prev) => ({ ...prev, [p.u]: g }));
        })
        .catch(() => {
          if (alive) setPlayerLogs((prev) => ({ ...prev, [p.u]: [] }));
        });
    }
    return () => {
      alive = false;
    };
  }, [candidatePlayers, playerLogs]);

  // Match each team game on `canonical` to the player who played it (via player game logs, or single-role-starter fallback)
  const gamePlayerMap = useMemo(() => {
    const bySeriesDate = new Map<string, { n: string; u: string; r: string; k: number; d: number; a: number; g15: number | null }>();
    for (const p of candidatePlayers) {
      const logs = playerLogs[p.u] || [];
      for (const pg of logs) {
        if (!sameChamp(pg[2] || "", canonical)) continue;
        const key = `${pg[0]}|${pg[1] || ""}|${pg[22] || ""}`;
        const keyFallback = `${pg[0]}|${pg[1] || ""}|${pg[6]}`;
        const info = { n: p.n, u: p.u, r: pg[10] || p.r, k: pg[3], d: pg[4], a: pg[5], g15: pg[21]?.[3] ?? null };
        bySeriesDate.set(key, info);
        if (!bySeriesDate.has(keyFallback)) bySeriesDate.set(keyFallback, info);
      }
    }
    const result = new Map<TeamGameRow, { n: string; u: string | null; r: string; k?: number; d?: number; a?: number; g15?: number | null }>();
    for (const e of pickEntries) {
      const r = e.r;
      const hit = bySeriesDate.get(`${r[0]}|${r[1] || ""}|${r[7]}`);
      if (hit) {
        result.set(r, hit);
        continue;
      }
      // Fallback: if only 1 player played that role in that year on this team's roster
      if (e.roleIdx != null) {
        const roleNameStr = ROLE_NAMES[e.roleIdx];
        const yr = r[0].slice(0, 4);
        const rosterYr = t.roster.find((x) => x.y === yr);
        const inRole = (rosterYr?.p || []).filter((x) => x.r === roleNameStr);
        if (inRole.length === 1) {
          result.set(r, { n: inRole[0].n, u: inRole[0].u, r: roleNameStr, g15: e.gd15 });
        } else if (inRole.length > 1) {
          const main = [...inRole].sort((a, b) => b.g - a.g)[0];
          result.set(r, { n: main.n, u: main.u, r: roleNameStr, g15: e.gd15 });
        }
      }
    }
    return result;
  }, [pickEntries, candidatePlayers, playerLogs, canonical, t.roster]);

  // Aggregate per-player stats on this champion for this team
  const playersSummary = useMemo(() => {
    const map = new Map<string, { n: string; u: string | null; r: string; g: number; w: number; k: number; d: number; a: number; kdaGames: number; gdSum: number; gdGames: number }>();
    for (const e of pickEntries) {
      const who = gamePlayerMap.get(e.r);
      const roleStr = who?.r || (e.roleIdx != null ? ROLE_NAMES[e.roleIdx] : "");
      const key = who?.u || who?.n || (roleStr ? `role:${roleStr}` : "unknown");
      const cur = map.get(key) || {
        n: who?.n || (roleStr ? roleName(roleStr) : "–"),
        u: who?.u ?? null,
        r: roleStr,
        g: 0,
        w: 0,
        k: 0,
        d: 0,
        a: 0,
        kdaGames: 0,
        gdSum: 0,
        gdGames: 0,
      };
      cur.g++;
      cur.w += e.r[7];
      if (who?.k != null && who.d != null && who.a != null) {
        cur.k += who.k;
        cur.d += who.d;
        cur.a += who.a;
        cur.kdaGames++;
      }
      const gd = e.gd15 ?? who?.g15 ?? null;
      if (gd != null) {
        cur.gdSum += gd;
        cur.gdGames++;
      }
      map.set(key, cur);
    }
    return [...map.values()].sort((a, b) => b.g - a.g || b.w - a.w);
  }, [pickEntries, gamePlayerMap]);

  // Draft synergies: most frequent teammate champions in the same 5-man composition
  const draftPartners = useMemo(() => {
    const counts = new Map<string, [number, number]>();
    for (const e of pickEntries) {
      for (const c of e.r[20] || []) {
        if (sameChamp(c, canonical)) continue;
        const cur = counts.get(c) || [0, 0];
        cur[0]++;
        cur[1] += e.r[7];
        counts.set(c, cur);
      }
    }
    return [...counts.entries()].sort((a, b) => b[1][0] - a[1][0] || b[1][1] - a[1][1]).slice(0, 6);
  }, [pickEntries, canonical]);

  const bansInfo = useMemo(() => {
    let byTeam = 0;
    let vsTeam = 0;
    for (const r of periodRows) {
      if ((r[19] || []).some((c) => sameChamp(c, canonical))) byTeam++;
      if ((r[21] || []).some((c) => sameChamp(c, canonical))) vsTeam++;
    }
    return { byTeam, vsTeam };
  }, [periodRows, canonical]);

  const years = useMemo(() => [...new Set(pickEntries.map((x) => x.r[0].slice(0, 4)))], [pickEntries]);
  const filtered = useMemo(
    () =>
      pickEntries.filter((e) => {
        if (year !== "all" && !e.r[0].startsWith(year)) return false;
        if (sideFilter !== "all" && e.r[6] !== sideFilter) return false;
        if (playerFilter !== "all") {
          const who = gamePlayerMap.get(e.r);
          if ((who?.u || who?.n || "") !== playerFilter) return false;
        }
        if (q.trim()) {
          const terms = q
            .split(/[,|]+|\s+vs\.?\s+|\s+v\s+/i)
            .map((s) => normText(s))
            .filter(Boolean);
          if (terms.length) {
            const who = gamePlayerMap.get(e.r);
            const hay = normText(
              `${e.r[4] || ""} ${e.r[5] || ""} ${e.r[3] || ""} ${e.r[2] || ""} ${who?.n || ""} ${who?.u || ""} ${(e.r[20] || []).map((c) => `${c} ${champName(c)}`).join(" ")}`,
            );
            const hayBare = bare(hay);
            const canonOpp = resolveTeamAlias(e.r[5] || e.r[4] || "");
            if (
              !terms.some((term) => {
                const qAlias = searchAlias(term);
                return (
                  hay.includes(term) ||
                  (bare(term).length >= 2 && hayBare.includes(bare(term))) ||
                  Boolean(qAlias && (hay.includes(normText(qAlias)) || (bare(qAlias).length >= 2 && hayBare.includes(bare(qAlias))))) ||
                  (canonOpp ? resolveTeamAlias(qAlias || term) === canonOpp || resolveTeamAlias(term) === canonOpp : false) ||
                  matchesPeriodEvent(e.r[2] || "", e.r[3] || "", term) ||
                  (e.r[20] || []).some((c) => matchesChampSearch(c, term))
                );
              })
            )
              return false;
          }
        }
        return true;
      }),
    [pickEntries, year, sideFilter, playerFilter, q, gamePlayerMap],
  );

  const [hidden, reveal] = useHidden(`teamchamp:${t.u}:${canonical}:${year}`, filtered.find((e) => isFresh(e.r[0]))?.r[0]);

  if (loading && !rows) return <Loading />;

  const totalG = pickEntries.length;
  const totalW = pickEntries.filter((e) => e.r[7] === 1).length;
  const blueEntries = pickEntries.filter((e) => e.r[6] === "b");
  const redEntries = pickEntries.filter((e) => e.r[6] === "r");
  const blueW = blueEntries.filter((e) => e.r[7] === 1).length;
  const redW = redEntries.filter((e) => e.r[7] === 1).length;
  const gdEntries = pickEntries.map((e) => e.gd15).filter((v): v is number => v != null);
  const avgGd15 = gdEntries.length > 0 ? Math.round(gdEntries.reduce((s, v) => s + v, 0) / gdEntries.length) : null;

  return (
    <Section
      title={`${t.name} · ${champName(canonical)}`}
      right={
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            value={canonical}
            onChange={(e) => onSelectChamp(e.target.value)}
            aria-label={tl("Champion")}
            className={select}
          >
            {!allChamps.some((x) => x.c.toLowerCase() === canonical.toLowerCase()) && (
              <option value={canonical}>{champName(canonical)} (0)</option>
            )}
            {allChamps.map((x) => (
              <option key={x.c} value={x.c}>
                {champName(x.c)} ({x.g})
              </option>
            ))}
          </select>
          <HubLink
            to={{
              kind: "champ",
              slug: resolveChampSlug(canonical),
              query: new URLSearchParams({
                team: t.u,
                ...(t.opps.map((o) => o.u || resolveTeamAlias(o.n) || prettySlug(o.n)).find((s) => s && s !== t.u)
                  ? { vs: t.opps.map((o) => o.u || resolveTeamAlias(o.n) || prettySlug(o.n)).find((s) => s && s !== t.u)! }
                  : {}),
                ...(playersSummary[0]?.u ? { player: playersSummary[0].u } : {}),
                ...(playersSummary[0]?.r ? { role: playersSummary[0].r } : {}),
                ...(year !== "all"
                  ? { p: `y${year}`, year }
                  : /^y\d{4}$/.test(period)
                    ? { p: period, year: period.slice(1) }
                    : period.startsWith("p:")
                      ? { p: period, patch: period.slice(2) }
                      : period.startsWith("e:")
                        ? { p: period, event: resolveEventSlug(period.slice(2)) }
                        : {}),
              }).toString(),
            }}
            className="text-[11px] text-rw-accent hover:underline"
          >
            {champName(canonical)} →
          </HubLink>
          {(() => {
            const opp0Slug = t.opps.map((o) => o.u || resolveTeamAlias(o.n) || prettySlug(o.n)).find((s) => s && s !== t.u);
            const cSlug = resolveChampSlug(canonical);
            const partnerSlug =
              draftPartners.map(([c]) => resolveChampSlug(c)).find((s) => s && s !== cSlug) ||
              allChamps.map((x) => resolveChampSlug(x.c)).find((s) => s && s !== cSlug);
            const qChamps = [cSlug, partnerSlug && partnerSlug !== cSlug ? partnerSlug : ""].filter(Boolean).join(",");
            const p0Slug = playersSummary.find((pl) => pl.u)?.u || t.roster[0]?.p[0]?.u;
            const p1Slug =
              playersSummary.map((pl) => pl.u).find((s) => s && s !== p0Slug) ||
              t.roster[0]?.p.map((x) => x.u).find((s) => s && s !== p0Slug);
            return (
              <>
                <HubLink
                  to={{ kind: "prep", a: t.u, ...(opp0Slug ? { b: opp0Slug } : {}), ...(period !== "all" ? { period } : {}) }}
                  className="text-[11px] text-rw-accent hover:underline"
                >
                  {tl("Match prep")} →
                </HubLink>
                <HubLink
                  to={{ kind: "compare", mode: "team", a: t.u, ...(opp0Slug ? { b: opp0Slug } : {}), ...(period !== "all" ? { period } : {}) }}
                  className="text-[11px] text-rw-accent hover:underline"
                >
                  {tl("Compare")} →
                </HubLink>
                <HubLink
                  to={{
                    kind: "counters",
                    query: `champ=${encodeURIComponent(cSlug)}${partnerSlug ? `&vs=${encodeURIComponent(partnerSlug)}` : ""}${playersSummary[0]?.r ? `&role=${encodeURIComponent(playersSummary[0].r)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}&team=${encodeURIComponent(t.u)}${opp0Slug ? `&vsteam=${encodeURIComponent(opp0Slug)}` : ""}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${year !== "all" ? `&patch=y${encodeURIComponent(year)}&year=${encodeURIComponent(year)}` : /^y\d{4}$/.test(period) ? `&patch=${encodeURIComponent(period)}&year=${encodeURIComponent(period.slice(1))}` : period.startsWith("p:") ? `&patch=${encodeURIComponent(period.slice(2))}` : period.startsWith("e:") ? `&event=${encodeURIComponent(resolveEventSlug(period.slice(2)))}` : ""}`,
                  }}
                  className="text-[11px] text-rw-accent hover:underline"
                >
                  {tl("Counter-picks")} →
                </HubLink>
                <HubLink
                  to={{
                    kind: "items",
                    query: `team=${encodeURIComponent(t.u)}${opp0Slug ? `&vs=${encodeURIComponent(opp0Slug)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}&champ=${encodeURIComponent(cSlug)}${partnerSlug ? `&vschamp=${encodeURIComponent(partnerSlug)}` : ""}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${year !== "all" ? `&year=${encodeURIComponent(year)}` : /^y\d{4}$/.test(period) ? `&year=${encodeURIComponent(period.slice(1))}` : period.startsWith("e:") ? `&event=${encodeURIComponent(resolveEventSlug(period.slice(2)))}` : period.startsWith("p:") ? `&patch=${encodeURIComponent(period.slice(2))}` : ""}`,
                  }}
                  className="text-[11px] text-rw-accent hover:underline"
                >
                  {tl("Item history")} →
                </HubLink>
                <HubLink
                  to={{ kind: "draft", query: `teams=${encodeURIComponent(t.u)}${opp0Slug ? `,${encodeURIComponent(opp0Slug)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}${playersSummary[0]?.r ? `&role=${encodeURIComponent(playersSummary[0].r)}` : ""}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}&champ=${encodeURIComponent(qChamps)}${period !== "all" ? `&p=${encodeURIComponent(period)}` : ""}` }}
                  className="text-[11px] text-rw-accent hover:underline"
                >
                  {tl("Draft board")} →
                </HubLink>
                <HubLink
                  to={{
                    kind: "tiers",
                    query: new URLSearchParams({
                      q: qChamps,
                      team: t.u,
                      ...(opp0Slug ? { vs: opp0Slug } : {}),
                      ...(p0Slug ? { player: p0Slug } : {}),
                      ...(p1Slug ? { vsplayer: p1Slug } : {}),
                      ...(playersSummary[0]?.r ? { role: playersSummary[0].r } : {}),
                      ...(t.rating?.league
                        ? {
                            scope: resolveLeagueSlug(t.rating.league) || t.rating.league,
                            league: resolveLeagueSlug(t.rating.league) || t.rating.league,
                          }
                        : {}),
                      ...(year !== "all"
                        ? { key: `y${year}`, year }
                        : /^y\d{4}$/.test(period)
                          ? { key: period, year: period.slice(1) }
                          : period.startsWith("p:")
                            ? { key: `p${period.slice(2)}`, patch: period.slice(2) }
                            : period.startsWith("e:")
                              ? { event: resolveEventSlug(period.slice(2)) }
                              : {}),
                    }).toString(),
                  }}
                  className="text-[11px] text-rw-accent hover:underline"
                >
                  {tl("Pro tier list")} →
                </HubLink>
                <HubLink
                  to={{
                    kind: "finder",
                    query: `team=${encodeURIComponent(t.u)}${opp0Slug ? `&vs=${encodeURIComponent(opp0Slug)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}${playersSummary[0]?.r ? `&role=${encodeURIComponent(playersSummary[0].r)}` : ""}&champ=${encodeURIComponent(cSlug)}${partnerSlug ? `&vschamp=${encodeURIComponent(partnerSlug)}` : ""}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${year !== "all" ? `&year=${encodeURIComponent(year)}` : /^y\d{4}$/.test(period) ? `&year=${encodeURIComponent(period.slice(1))}` : period.startsWith("e:") ? `&event=${encodeURIComponent(resolveEventSlug(period.slice(2)))}` : period.startsWith("p:") ? `&patch=${encodeURIComponent(period.slice(2))}` : ""}`,
                  }}
                  className="text-[11px] text-rw-accent hover:underline"
                >
                  {tl("Game finder")} →
                </HubLink>
                <HubLink
                  to={{
                    kind: "rankings",
                    query: new URLSearchParams({
                      q: [t.u, opp0Slug, p0Slug, p1Slug].filter(Boolean).join(","),
                      ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                    }).toString(),
                  }}
                  className="text-[11px] text-rw-accent hover:underline"
                >
                  {tl("Power rankings")} →
                </HubLink>
                <HubLink
                  to={{
                    kind: "leaders",
                    query: new URLSearchParams({
                      q: [t.u, opp0Slug, p0Slug, p1Slug].filter(Boolean).join(","),
                      team: t.u,
                      ...(opp0Slug ? { vs: opp0Slug } : {}),
                      ...(p0Slug ? { player: p0Slug } : {}),
                      ...(p1Slug ? { vsplayer: p1Slug } : {}),
                      ...(playersSummary[0]?.r ? { role: playersSummary[0].r } : {}),
                      champ: cSlug,
                      ...(partnerSlug ? { vschamp: partnerSlug } : {}),
                      ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                      ...(year !== "all"
                        ? { year }
                        : /^y\d{4}$/.test(period)
                          ? { year: period.slice(1) }
                          : period.startsWith("e:")
                            ? { event: resolveEventSlug(period.slice(2)) }
                            : {}),
                    }).toString(),
                  }}
                  className="text-[11px] text-rw-accent hover:underline"
                >
                  {tl("Player leaderboards")} →
                </HubLink>
              </>
            );
          })()}
          {!hidden && totalG > 0 && (
            <>
              <CopyTeamChampPost
                team={t}
                champ={canonical}
                totalG={totalG}
                totalW={totalW}
                avgGd15={avgGd15}
                players={playersSummary}
              />
              <SectionCard
                section={`${t.name} · ${champName(canonical)}`}
                sub={`${totalW}–${totalG - totalW} (${winRate(totalW, totalG)})`}
                name={`${t.u}-${prettySlug(canonical)}`}
                rows={() =>
                  [
                    ...playersSummary.map((pl) => ({
                      champ: canonical,
                      team: t.name,
                      label: `${pl.n}${pl.r ? ` (${roleName(pl.r)})` : ""}`,
                      sub: pl.kdaGames > 0 ? `KDA ${fmtDec((pl.k + pl.a) / Math.max(pl.d, 1), 2)}` : undefined,
                      value: `${pl.w}–${pl.g - pl.w} (${winRate(pl.w, pl.g)})`,
                      win: pl.g > 0 ? pl.w / pl.g >= 0.5 : undefined,
                    })),
                    ...filtered.slice(0, 8).map((e) => ({
                      champ: canonical,
                      team: t.name,
                      label: `vs ${e.r[4]}`,
                      sub: `${e.r[3]} · ${fmtDate(e.r[0])}`,
                      value: e.r[7] ? tc("short result", "W") : tc("short result", "L"),
                      win: e.r[7] === 1,
                    })),
                  ].map((r, idx) => ({ rank: idx + 1, ...r }))
                }
              />
            </>
          )}
          <button type="button" onClick={onClose} className="text-[11px] text-rw-sub hover:text-rw-text">
            {tl("Close")}
          </button>
        </div>
      }
    >
      <div className="space-y-3 text-xs">
        {/* Top KPI Strip */}
        {(() => {
          const opp0Slug = t.opps.map((o) => o.u || resolveTeamAlias(o.n) || prettySlug(o.n)).find((s) => s && s !== t.u);
          const p0Slug = playersSummary.find((pl) => pl.u)?.u || t.roster[0]?.p[0]?.u;
          const p1Slug =
            playersSummary.map((pl) => pl.u).find((s) => s && s !== p0Slug) ||
            t.roster[0]?.p.map((x) => x.u).find((s) => s && s !== p0Slug);
          const lgParam = t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : "";
          const kpiPeriod =
            year !== "all"
              ? `&year=${encodeURIComponent(year)}`
              : /^y\d{4}$/.test(period)
                ? `&year=${encodeURIComponent(period.slice(1))}`
                : period.startsWith("e:")
                  ? `&event=${encodeURIComponent(resolveEventSlug(period.slice(2)))}`
                  : period.startsWith("p:")
                    ? `&patch=${encodeURIComponent(period.slice(2))}`
                    : "";
          const kpiExtra = `${opp0Slug ? `&vs=${encodeURIComponent(opp0Slug)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}${playersSummary[0]?.r ? `&role=${encodeURIComponent(playersSummary[0].r)}` : ""}${lgParam}${kpiPeriod}`;
          return (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <Stat
                label={tl("Picks")}
                value={totalG > 0 ? `${totalW}–${totalG - totalW} (${winRate(totalW, totalG)})` : tl("{n} games", { n: 0 })}
                sub={tn("{n} game", "{n} games", totalG)}
                to={
                  totalG > 0
                    ? {
                        kind: "finder",
                        query: `team=${encodeURIComponent(t.u)}&champ=${encodeURIComponent(resolveChampSlug(canonical))}${kpiExtra}`,
                      }
                    : undefined
                }
              />
              <Stat
                label={tl("Blue / red side")}
                value={
                  totalG > 0
                    ? `${blueEntries.length ? winRate(blueW, blueEntries.length) : "–"} / ${redEntries.length ? winRate(redW, redEntries.length) : "–"}`
                    : "–"
                }
                sub={`${blueW}–${blueEntries.length - blueW} ${tl("Blue side")} · ${redW}–${redEntries.length - redW} ${tl("Red side")}`}
                to={
                  totalG > 0
                    ? {
                        kind: "finder",
                        query: `team=${encodeURIComponent(t.u)}&champ=${encodeURIComponent(resolveChampSlug(canonical))}&side=b${kpiExtra}`,
                      }
                    : undefined
                }
              />
              <Stat
                label={tl("Gold @15")}
                value={avgGd15 != null ? `${avgGd15 > 0 ? "+" : ""}${fmtNum(avgGd15)}` : "–"}
                sub={tl("Average lead over the lane opponent at 15 minutes")}
                to={{
                  kind: "team",
                  slug: t.u,
                  tab: "stats",
                  query: new URLSearchParams({
                    ...(year !== "all" ? { p: `y${year}` } : period !== "all" ? { p: period } : {}),
                    champ: resolveChampSlug(canonical),
                    ...(p0Slug ? { player: p0Slug } : {}),
                    ...(opp0Slug || p0Slug ? { q: [opp0Slug, p0Slug].filter(Boolean).join(",") } : {}),
                  }).toString(),
                }}
              />
              <Stat
                label={tl("Bans")}
                value={`${bansInfo.byTeam} / ${bansInfo.vsTeam}`}
                sub={tl("Banned it {n} times · banned against them {m} times", { n: bansInfo.byTeam, m: bansInfo.vsTeam })}
                to={
                  bansInfo.byTeam + bansInfo.vsTeam > 0
                    ? {
                        kind: "finder",
                        query: `team=${encodeURIComponent(t.u)}${opp0Slug ? `&vs=${encodeURIComponent(opp0Slug)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}&ban=${encodeURIComponent(resolveChampSlug(canonical))}${lgParam}${kpiPeriod}`,
                      }
                    : undefined
                }
              />
            </div>
          );
        })()}

        {/* Players on this team who played the champion + Most paired with */}
        {totalG > 0 && (
          <div className="grid gap-3 md:grid-cols-2">
            {playersSummary.length > 0 && (
              <div className="bg-rw-bg border border-rw-border rounded-lg p-2.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-[10px] font-semibold uppercase tracking-wider text-rw-muted">
                  <span>{tl("Most games on {champion}", { champion: champName(canonical) })}</span>
                  {playersSummary.length >= 1 && playersSummary[0].u && (() => {
                    const p0Slug = playersSummary[0].u;
                    const p1Slug = playersSummary.map((pl) => pl.u).find((s) => s && s !== p0Slug);
                    const opp0Slug = t.opps.map((o) => o.u || resolveTeamAlias(o.n) || prettySlug(o.n)).find((s) => s && s !== t.u);
                    const cSlug = resolveChampSlug(canonical);
                    const partnerSlug =
                      draftPartners.map(([c]) => resolveChampSlug(c)).find((s) => s && s !== cSlug) ||
                      allChamps.map((x) => resolveChampSlug(x.c)).find((s) => s && s !== cSlug);
                    const qChamps = [cSlug, partnerSlug].filter(Boolean).join(",");
                    return (
                    <span className="flex flex-wrap items-center gap-2 font-normal normal-case tracking-normal">
                      <HubLink
                        to={{ kind: "prep", a: t.u, ...(opp0Slug ? { b: opp0Slug } : {}), ...(period !== "all" ? { period } : {}) }}
                        className="text-rw-accent hover:underline"
                      >
                        {tl("Match prep")} →
                      </HubLink>
                      <HubLink
                        to={{
                          kind: "compare",
                          mode: "player",
                          a: p0Slug,
                          ...(p1Slug ? { b: p1Slug } : {}),
                          period: period !== "all" ? period : undefined,
                        }}
                        className="text-rw-accent hover:underline"
                      >
                        {tl("Compare")} →
                      </HubLink>
                      <HubLink
                        to={{
                          kind: "counters",
                          query: `champ=${encodeURIComponent(cSlug)}${partnerSlug ? `&vs=${encodeURIComponent(partnerSlug)}` : ""}${playersSummary[0].r ? `&role=${encodeURIComponent(playersSummary[0].r)}` : ""}&player=${encodeURIComponent(p0Slug)}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}&team=${encodeURIComponent(t.u)}${opp0Slug ? `&vsteam=${encodeURIComponent(opp0Slug)}` : ""}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${/^y\d{4}$/.test(period) ? `&patch=${encodeURIComponent(period)}&year=${encodeURIComponent(period.slice(1))}` : period.startsWith("p:") ? `&patch=${encodeURIComponent(period.slice(2))}` : period.startsWith("e:") ? `&event=${encodeURIComponent(resolveEventSlug(period.slice(2)))}` : ""}`,
                        }}
                        className="text-rw-accent hover:underline"
                      >
                        {tl("Counters")} →
                      </HubLink>
                      <HubLink
                        to={{
                          kind: "draft",
                          query: `teams=${encodeURIComponent(t.u)}${opp0Slug ? `,${encodeURIComponent(opp0Slug)}` : ""}&player=${encodeURIComponent(p0Slug)}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}&champ=${encodeURIComponent(qChamps)}${playersSummary[0].r ? `&role=${encodeURIComponent(playersSummary[0].r)}` : ""}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${period !== "all" ? `&p=${encodeURIComponent(period)}` : ""}`,
                        }}
                        className="text-rw-accent hover:underline"
                      >
                        {tl("Draft board")} →
                      </HubLink>
                      <HubLink
                        to={{
                          kind: "items",
                          query: `player=${encodeURIComponent(p0Slug)}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}&team=${encodeURIComponent(t.u)}${opp0Slug ? `&vs=${encodeURIComponent(opp0Slug)}` : ""}&champ=${encodeURIComponent(cSlug)}${partnerSlug ? `&vschamp=${encodeURIComponent(partnerSlug)}` : ""}${playersSummary[0].r ? `&role=${encodeURIComponent(playersSummary[0].r)}` : ""}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${/^y\d{4}$/.test(period) ? `&year=${encodeURIComponent(period.slice(1))}` : period.startsWith("e:") ? `&event=${encodeURIComponent(resolveEventSlug(period.slice(2)))}` : period.startsWith("p:") ? `&patch=${encodeURIComponent(period.slice(2))}` : ""}`,
                        }}
                        className="text-rw-accent hover:underline"
                      >
                        {tl("Item history")} →
                      </HubLink>
                      <HubLink
                        to={{
                          kind: "finder",
                          query: `player=${encodeURIComponent(p0Slug)}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}&team=${encodeURIComponent(t.u)}${opp0Slug ? `&vs=${encodeURIComponent(opp0Slug)}` : ""}&champ=${encodeURIComponent(cSlug)}${partnerSlug ? `&vschamp=${encodeURIComponent(partnerSlug)}` : ""}${playersSummary[0].r ? `&role=${encodeURIComponent(playersSummary[0].r)}` : ""}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${/^y\d{4}$/.test(period) ? `&year=${encodeURIComponent(period.slice(1))}` : period.startsWith("e:") ? `&event=${encodeURIComponent(resolveEventSlug(period.slice(2)))}` : period.startsWith("p:") ? `&patch=${encodeURIComponent(period.slice(2))}` : ""}`,
                        }}
                        className="text-rw-accent hover:underline"
                      >
                        {tl("Game finder")} →
                      </HubLink>
                      <HubLink
                        to={{
                          kind: "tiers",
                          query: new URLSearchParams({
                            q: qChamps,
                            team: t.u,
                            ...(opp0Slug ? { vs: opp0Slug } : {}),
                            player: p0Slug,
                            ...(p1Slug ? { vsplayer: p1Slug } : {}),
                            ...(playersSummary[0].r ? { role: playersSummary[0].r } : {}),
                            ...(t.rating?.league
                              ? {
                                  scope: resolveLeagueSlug(t.rating.league) || t.rating.league,
                                  league: resolveLeagueSlug(t.rating.league) || t.rating.league,
                                }
                              : {}),
                            ...(/^y\d{4}$/.test(period)
                              ? { key: period, year: period.slice(1) }
                              : period.startsWith("p:")
                                ? { key: `p${period.slice(2)}`, patch: period.slice(2) }
                                : period.startsWith("e:")
                                  ? { event: resolveEventSlug(period.slice(2)) }
                                  : {}),
                          }).toString(),
                        }}
                        className="text-rw-accent hover:underline"
                      >
                        {tl("Pro tier list")} →
                      </HubLink>
                      <HubLink
                        to={{
                          kind: "leaders",
                          query: new URLSearchParams({
                            q: [p0Slug, p1Slug, t.u, opp0Slug].filter(Boolean).join(","),
                            team: t.u,
                            ...(opp0Slug ? { vs: opp0Slug } : {}),
                            player: p0Slug,
                            ...(p1Slug ? { vsplayer: p1Slug } : {}),
                            champ: cSlug,
                            ...(partnerSlug ? { vschamp: partnerSlug } : {}),
                            ...(playersSummary[0].r ? { role: playersSummary[0].r } : {}),
                            ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                            ...(/^y\d{4}$/.test(period)
                              ? { year: period.slice(1) }
                              : period.startsWith("e:")
                                ? { event: resolveEventSlug(period.slice(2)) }
                                : {}),
                          }).toString(),
                        }}
                        className="text-rw-accent hover:underline"
                      >
                        {tl("Player leaderboards")} →
                      </HubLink>
                      <HubLink
                        to={{
                          kind: "rankings",
                          query: new URLSearchParams({
                            q: [t.u, opp0Slug, p0Slug, p1Slug].filter(Boolean).join(","),
                            ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                          }).toString(),
                        }}
                        className="text-rw-accent hover:underline"
                      >
                        {tl("Power rankings")} →
                      </HubLink>
                    </span>
                    );
                  })()}
                </div>
                <ul className="space-y-1">
                  {playersSummary.map((pl) => {
                    const plOpp0Slug = t.opps.map((o) => o.u || resolveTeamAlias(o.n) || prettySlug(o.n)).find((s) => s && s !== t.u);
                    const plMateSlug = playersSummary.map((x) => x.u).find((s) => s && s !== pl.u) || t.roster[0]?.p.map((x) => x.u).find((s) => s && s !== pl.u);
                    const plPartnerSlug = draftPartners[0]?.[0] ? resolveChampSlug(draftPartners[0][0]) : undefined;
                    const plChampQ = `champ=${encodeURIComponent(resolveChampSlug(canonical))}${plPartnerSlug ? `&vschamp=${encodeURIComponent(plPartnerSlug)}` : ""}&team=${encodeURIComponent(t.u)}${plOpp0Slug ? `&vs=${encodeURIComponent(plOpp0Slug)}&q=${encodeURIComponent(plOpp0Slug)}` : ""}${plMateSlug ? `&vsplayer=${encodeURIComponent(plMateSlug)}` : ""}${pl.r ? `&role=${encodeURIComponent(pl.r)}` : ""}${period !== "all" ? `&p=${encodeURIComponent(period)}` : ""}`;
                    return (
                    <li key={pl.u || pl.n} className="flex items-center justify-between gap-2 min-w-0">
                      <span className="flex items-center gap-1.5 min-w-0">
                        {pl.u ? (
                          <HubLink
                            to={{
                              kind: "player",
                              slug: pl.u,
                              tab: "champions",
                              query: plChampQ,
                            }}
                            className="shrink-0 hover:opacity-80"
                            title={pl.n}
                          >
                            <PlayerPhoto slug={pl.u ?? undefined} name={pl.n} team={t.name} size={20} />
                          </HubLink>
                        ) : (
                          <PlayerPhoto slug={pl.u ?? undefined} name={pl.n} team={t.name} size={20} />
                        )}
                        {pl.u ? (
                          <HubLink
                            to={{
                              kind: "player",
                              slug: pl.u,
                              tab: "champions",
                              query: plChampQ,
                            }}
                            className="font-semibold text-rw-text hover:text-rw-accent truncate"
                          >
                            {pl.n}
                          </HubLink>
                        ) : (
                          <span className="font-semibold text-rw-text truncate">{pl.n}</span>
                        )}
                        {pl.r && <span className="text-[10px] text-rw-muted shrink-0">· {roleName(pl.r)}</span>}
                      </span>
                      <span className="text-rw-sub tabular-nums shrink-0 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setPlayerFilter(playerFilter === (pl.u || pl.n) ? "all" : pl.u || pl.n)}
                          className={`hover:text-rw-accent hover:underline ${playerFilter === (pl.u || pl.n) ? "text-rw-accent font-semibold" : ""}`}
                          title={tl("Every game")}
                        >
                          {pl.g}G · {pl.w}–{pl.g - pl.w} ({winRate(pl.w, pl.g)})
                        </button>
                        {pl.kdaGames > 0 &&
                          (pl.u ? (
                            <>
                              {" · "}
                              <HubLink
                                to={{
                                  kind: "player",
                                  slug: pl.u,
                                  tab: "champions",
                                  query: plChampQ,
                                }}
                                className="hover:text-rw-accent hover:underline"
                              >
                                {`KDA ${fmtDec((pl.k + pl.a) / Math.max(pl.d, 1), 2)}`}
                              </HubLink>
                            </>
                          ) : (
                            ` · KDA ${fmtDec((pl.k + pl.a) / Math.max(pl.d, 1), 2)}`
                          ))}
                        {pl.gdGames > 0 && (
                          <span className="text-rw-muted">
                            {` · GD@15 ${Math.round(pl.gdSum / pl.gdGames) > 0 ? "+" : ""}${Math.round(pl.gdSum / pl.gdGames)}`}
                          </span>
                        )}
                      </span>
                    </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {draftPartners.length > 0 && (
              <div className="bg-rw-bg border border-rw-border rounded-lg p-2.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-[10px] font-semibold uppercase tracking-wider text-rw-muted">
                  <span>{tl("With {name}", { name: champName(canonical) })}</span>
                  {(() => {
                    const opp0Slug = t.opps.map((o) => o.u || resolveTeamAlias(o.n) || prettySlug(o.n)).find((s) => s && s !== t.u);
                    const cSlug = resolveChampSlug(canonical);
                    const partnerSlug = draftPartners[0]?.[0] ? resolveChampSlug(draftPartners[0][0]) : undefined;
                    const qChamps = [cSlug, partnerSlug].filter(Boolean).join(",");
                    const p0Slug = playersSummary.find((pl) => pl.u)?.u || t.roster[0]?.p[0]?.u;
                    const p1Slug =
                      playersSummary.map((pl) => pl.u).find((s) => s && s !== p0Slug) ||
                      t.roster[0]?.p.map((x) => x.u).find((s) => s && s !== p0Slug);
                    return (
                  <span className="flex flex-wrap items-center gap-2 font-normal normal-case tracking-normal">
                    <HubLink
                      to={{ kind: "prep", a: t.u, ...(opp0Slug ? { b: opp0Slug } : {}), ...(period !== "all" ? { period } : {}) }}
                      className="text-rw-accent hover:underline"
                    >
                      {tl("Match prep")} →
                    </HubLink>
                    <HubLink
                      to={{ kind: "compare", mode: "team", a: t.u, ...(opp0Slug ? { b: opp0Slug } : {}), ...(period !== "all" ? { period } : {}) }}
                      className="text-rw-accent hover:underline"
                    >
                      {tl("Compare")} →
                    </HubLink>
                    {partnerSlug && (
                      <>
                        <HubLink
                          to={{
                            kind: "counters",
                            query: `champ=${encodeURIComponent(cSlug)}&vs=${encodeURIComponent(partnerSlug)}${playersSummary[0]?.r ? `&role=${encodeURIComponent(playersSummary[0].r)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}&team=${encodeURIComponent(t.u)}${opp0Slug ? `&vsteam=${encodeURIComponent(opp0Slug)}` : ""}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${/^y\d{4}$/.test(period) ? `&patch=${encodeURIComponent(period)}&year=${encodeURIComponent(period.slice(1))}` : period.startsWith("p:") ? `&patch=${encodeURIComponent(period.slice(2))}` : period.startsWith("e:") ? `&event=${encodeURIComponent(resolveEventSlug(period.slice(2)))}` : ""}`,
                          }}
                          className="text-rw-accent hover:underline"
                        >
                          {tl("Counters")} →
                        </HubLink>
                        <HubLink
                          to={{
                            kind: "finder",
                            query: `team=${encodeURIComponent(t.u)}${opp0Slug ? `&vs=${encodeURIComponent(opp0Slug)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}&champ=${encodeURIComponent(cSlug)},${encodeURIComponent(partnerSlug)}${/^y\d{4}$/.test(period) ? `&year=${encodeURIComponent(period.slice(1))}` : period.startsWith("e:") ? `&event=${encodeURIComponent(resolveEventSlug(period.slice(2)))}` : period.startsWith("p:") ? `&patch=${encodeURIComponent(period.slice(2))}` : ""}`,
                          }}
                          className="text-rw-accent hover:underline"
                        >
                          {tl("Game finder")} →
                        </HubLink>
                      </>
                    )}
                    <HubLink
                      to={{
                        kind: "draft",
                        query: `teams=${encodeURIComponent(t.u)}${opp0Slug ? `,${encodeURIComponent(opp0Slug)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}${playersSummary[0]?.r ? `&role=${encodeURIComponent(playersSummary[0].r)}` : ""}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}&champ=${encodeURIComponent(qChamps)}${period !== "all" ? `&p=${encodeURIComponent(period)}` : ""}`,
                      }}
                      className="text-rw-accent hover:underline"
                    >
                      {tl("Draft board")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "items",
                        query: `team=${encodeURIComponent(t.u)}${opp0Slug ? `&vs=${encodeURIComponent(opp0Slug)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}&champ=${encodeURIComponent(cSlug)}${partnerSlug ? `&vschamp=${encodeURIComponent(partnerSlug)}` : ""}${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${/^y\d{4}$/.test(period) ? `&year=${encodeURIComponent(period.slice(1))}` : period.startsWith("e:") ? `&event=${encodeURIComponent(resolveEventSlug(period.slice(2)))}` : period.startsWith("p:") ? `&patch=${encodeURIComponent(period.slice(2))}` : ""}`,
                      }}
                      className="text-rw-accent hover:underline"
                    >
                      {tl("Item history")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "tiers",
                        query: new URLSearchParams({
                          q: qChamps,
                          team: t.u,
                          ...(opp0Slug ? { vs: opp0Slug } : {}),
                          ...(p0Slug ? { player: p0Slug } : {}),
                          ...(p1Slug ? { vsplayer: p1Slug } : {}),
                          ...(playersSummary[0]?.r ? { role: playersSummary[0].r } : {}),
                          ...(t.rating?.league
                            ? {
                                scope: resolveLeagueSlug(t.rating.league) || t.rating.league,
                                league: resolveLeagueSlug(t.rating.league) || t.rating.league,
                              }
                            : {}),
                          ...(/^y\d{4}$/.test(period)
                            ? { key: period, year: period.slice(1) }
                            : period.startsWith("p:")
                              ? { key: `p${period.slice(2)}`, patch: period.slice(2) }
                              : period.startsWith("e:")
                                ? { event: resolveEventSlug(period.slice(2)) }
                                : {}),
                        }).toString(),
                      }}
                      className="text-rw-accent hover:underline"
                    >
                      {tl("Pro tier list")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "leaders",
                        query: new URLSearchParams({
                          q: [t.u, opp0Slug, p0Slug, p1Slug].filter(Boolean).join(","),
                          team: t.u,
                          ...(opp0Slug ? { vs: opp0Slug } : {}),
                          ...(p0Slug ? { player: p0Slug } : {}),
                          ...(p1Slug ? { vsplayer: p1Slug } : {}),
                          ...(playersSummary[0]?.r ? { role: playersSummary[0].r } : {}),
                          champ: cSlug,
                          ...(partnerSlug ? { vschamp: partnerSlug } : {}),
                          ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                          ...(/^y\d{4}$/.test(period)
                            ? { year: period.slice(1) }
                            : period.startsWith("e:")
                              ? { event: resolveEventSlug(period.slice(2)) }
                              : {}),
                        }).toString(),
                      }}
                      className="text-rw-accent hover:underline"
                    >
                      {tl("Player leaderboards")} →
                    </HubLink>
                    <HubLink
                      to={{
                        kind: "rankings",
                        query: new URLSearchParams({
                          q: [t.u, opp0Slug, p0Slug, p1Slug].filter(Boolean).join(","),
                          ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
                        }).toString(),
                      }}
                      className="text-rw-accent hover:underline"
                    >
                      {tl("Power rankings")} →
                    </HubLink>
                  </span>
                    );
                  })()}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1">
                  {(() => {
                    const maxPartG = Math.max(1, ...draftPartners.map(([, [g]]) => g));
                    return draftPartners.map(([c, [g, w]]) => {
                      const good = g > 0 && w / g >= 0.5;
                      return (
                        <button
                          key={c}
                          type="button"
                          onClick={() => onSelectChamp(c)}
                          className="flex items-center justify-between gap-1.5 min-w-0 text-left hover:bg-rw-raised rounded px-1 py-0.5"
                        >
                          <span className="flex items-center gap-1.5 min-w-0">
                            <ChampIcon name={c} size={16} />
                            <span className="truncate text-rw-text">{champName(c)}</span>
                          </span>
                          <span className="inline-flex items-center gap-1.5 text-rw-sub tabular-nums shrink-0 text-[11px]">
                            <span className="w-7 h-1.5 bg-rw-raised rounded-full overflow-hidden hidden sm:inline-block shrink-0">
                              <span className="block h-full bg-rw-accent/70 rounded-full" style={{ width: `${Math.max(8, Math.round((g / maxPartG) * 100))}%` }} />
                            </span>
                            <span>{g}G</span>
                            <span className="text-rw-muted">·</span>
                            <span className={`w-9 text-right ${good ? "text-rw-teal font-semibold" : "text-rw-red"}`}>{winRate(w, g)}</span>
                          </span>
                        </button>
                      );
                    });
                  })()}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Game Log */}
        {totalG === 0 ? (
          <p className="text-rw-muted py-2">
            {tl("Not picked in this period")}
          </p>
        ) : (
          <div className="space-y-2 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-rw-muted">
                {tl("Every game on {champ}", { champ: champName(canonical) })}
              </span>
              {years.length > 1 && (
                <select
                  value={year}
                  onChange={(e) => {
                    setYear(e.target.value);
                    setLimit(25);
                  }}
                  aria-label={tl("Year")}
                  className={select}
                >
                  <option value="all">{tl("All years")}</option>
                  {years.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              )}
              <select
                value={sideFilter}
                onChange={(e) => {
                  setSideFilter(e.target.value as "all" | "b" | "r");
                  setLimit(25);
                }}
                aria-label={tl("Blue / red side")}
                className={select}
              >
                <option value="all">{tl("All")}</option>
                <option value="b">{tl("Blue side")}</option>
                <option value="r">{tl("Red side")}</option>
              </select>
              {playersSummary.length > 1 && (
                <select
                  value={playerFilter}
                  onChange={(e) => {
                    setPlayerFilter(e.target.value);
                    setLimit(25);
                  }}
                  aria-label={tl("Player")}
                  className={select}
                >
                  <option value="all">{tl("All")}</option>
                  {playersSummary.map((p) => (
                    <option key={p.u || p.n} value={p.u || p.n}>
                      {p.n} ({p.g})
                    </option>
                  ))}
                </select>
              )}
              {(pickEntries.length > 5 || Boolean(q.trim())) && (
                <input
                  type="search"
                  value={q}
                  onChange={(e) => {
                    setQ(e.target.value);
                    setLimit(25);
                  }}
                  placeholder={tl("Filter by opponent or tournament…")}
                  aria-label={tl("Filter by opponent or tournament…")}
                  className={`${select} w-48 placeholder-rw-muted`}
                />
              )}
              <HubLink
                to={{
                  kind: "finder",
                  query: `team=${encodeURIComponent(t.u)}${
                    t.opps.map((o) => o.u || resolveTeamAlias(o.n) || prettySlug(o.n)).find((s) => s && s !== t.u)
                      ? `&vs=${encodeURIComponent(t.opps.map((o) => o.u || resolveTeamAlias(o.n) || prettySlug(o.n)).find((s) => s && s !== t.u)!)}`
                      : ""
                  }&champ=${encodeURIComponent(resolveChampSlug(canonical))}${
                    draftPartners[0]?.[0] && resolveChampSlug(draftPartners[0][0]) !== resolveChampSlug(canonical)
                      ? `&vschamp=${encodeURIComponent(resolveChampSlug(draftPartners[0][0]))}`
                      : ""
                  }${
                    playersSummary[0]?.r ? `&role=${encodeURIComponent(playersSummary[0].r)}` : ""
                  }${t.rating?.league ? `&league=${encodeURIComponent(resolveLeagueSlug(t.rating.league) || t.rating.league)}` : ""}${
                    year !== "all"
                      ? `&year=${encodeURIComponent(year)}`
                      : /^y\d{4}$/.test(period)
                        ? `&year=${encodeURIComponent(period.slice(1))}`
                        : period.startsWith("e:")
                          ? `&event=${encodeURIComponent(resolveEventSlug(period.slice(2)))}`
                          : period.startsWith("p:")
                            ? `&patch=${encodeURIComponent(period.slice(2))}`
                            : ""
                  }${sideFilter !== "all" ? `&side=${sideFilter}` : ""}${
                    playerFilter !== "all"
                      ? `&player=${encodeURIComponent(playerFilter)}`
                      : playersSummary[0]?.u
                        ? `&player=${encodeURIComponent(playersSummary[0].u)}`
                        : ""
                  }`,
                }}
                className="text-[11px] text-rw-sub hover:text-rw-accent hover:underline"
              >
                {tn("{n} game", "{n} games", filtered.length)}
                {!hidden && filtered.length > 0 && (
                  <>
                    {" · "}
                    {tl("{pct} win rate", {
                      pct: winRate(
                        filtered.filter((e) => e.r[7] === 1).length,
                        filtered.length,
                      ),
                    })}
                  </>
                )}
              </HubLink>
              {hidden && <RevealButton onReveal={reveal} small />}
            </div>

            <ul className="space-y-1">
              {filtered.slice(0, limit).map((e, i) => {
                const r = e.r;
                const hide = hidden && isFresh(r[0]);
                const who = gamePlayerMap.get(r);
                const roleStr = who?.r || (e.roleIdx != null ? ROLE_NAMES[e.roleIdx] : "");
                const otherPicks = (r[20] || []).filter((_, idx) => idx !== e.idx);
                return (
                  <li key={i} className="flex items-center justify-between gap-2 min-w-0 py-0.5 border-t border-rw-border/40 first:border-t-0">
                    <span className="flex items-center gap-1.5 min-w-0">
                      {!hide && r[1] ? (
                        <HubLink
                          to={{ kind: "match", slug: r[1] }}
                          className={`w-3.5 shrink-0 font-bold hover:underline ${r[7] ? "text-rw-teal" : "text-rw-red"}`}
                        >
                          {r[7] ? tc("short result", "W") : tc("short result", "L")}
                        </HubLink>
                      ) : (
                        <span className={`w-3.5 shrink-0 font-bold ${hide ? "text-rw-muted" : r[7] ? "text-rw-teal" : "text-rw-red"}`}>
                          {hide ? "?" : r[7] ? tc("short result", "W") : tc("short result", "L")}
                        </span>
                      )}
                      <HubLink
                        to={{
                          kind: "champ",
                          slug: resolveChampSlug(canonical),
                          query: `team=${encodeURIComponent(t.u)}&vs=${encodeURIComponent(r[5] || resolveTeamAlias(r[4]) || prettySlug(r[4]))}${otherPicks[0] ? `&vschamp=${encodeURIComponent(resolveChampSlug(otherPicks[0]))}` : ""}${who?.u ? `&player=${encodeURIComponent(who.u)}` : ""}${roleStr ? `&role=${encodeURIComponent(roleStr)}` : ""}${/^\d{4}/.test(r[0]) ? `&p=y${r[0].slice(0, 4)}&year=${r[0].slice(0, 4)}` : ""}`,
                        }}
                        className="shrink-0"
                      >
                        <ChampIcon name={canonical} size={18} />
                      </HubLink>
                      <span className="inline-flex items-center gap-1 truncate min-w-0">
                        {who && (
                          <>
                            <HubLink
                              to={{
                                kind: "player",
                                slug: who.u || resolvePlayerSlug(who.n),
                                query: `team=${encodeURIComponent(t.u)}&q=${encodeURIComponent(r[5] || resolveTeamAlias(r[4]) || prettySlug(r[4]))}&champ=${encodeURIComponent(resolveChampSlug(canonical))}${roleStr ? `&role=${encodeURIComponent(roleStr)}` : ""}${/^\d{4}/.test(r[0]) ? `&p=y${r[0].slice(0, 4)}` : ""}`,
                              }}
                              className="shrink-0 hover:opacity-80"
                              title={who.n}
                            >
                              <PlayerPhoto name={who.n} team={t.name} slug={who.u ?? undefined} size={15} />
                            </HubLink>
                            {who.u ? (
                              <PlayerLink
                                name={who.n}
                                u={who.u}
                                query={`team=${encodeURIComponent(t.u)}&q=${encodeURIComponent(r[5] || resolveTeamAlias(r[4]) || prettySlug(r[4]))}&champ=${encodeURIComponent(resolveChampSlug(canonical))}${roleStr ? `&role=${encodeURIComponent(roleStr)}` : ""}${/^\d{4}/.test(r[0]) ? `&p=y${r[0].slice(0, 4)}` : ""}`}
                                className="font-semibold text-rw-text hover:text-rw-accent"
                              />
                            ) : (
                              <span className="font-semibold text-rw-text">{who.n}</span>
                            )}{" "}
                            {who.k != null && (
                              !hide && r[1] ? (
                                <HubLink to={{ kind: "match", slug: r[1] }} className="text-rw-text hover:text-rw-accent hover:underline tabular-nums">
                                  {who.k}/{who.d}/{who.a}
                                </HubLink>
                              ) : (
                                <span className="text-rw-text tabular-nums">{hide ? "?/?/?" : `${who.k}/${who.d}/${who.a}`}</span>
                              )
                            )}{" "}
                          </>
                        )}
                        <span className="text-rw-sub inline-flex items-center gap-1">
                          <HubLink
                            to={{
                              kind: "compare",
                              mode: "team",
                              a: t.u,
                              b: r[5] || resolveTeamAlias(r[4]) || prettySlug(r[4]),
                              period: /^\d{4}/.test(r[0]) ? `y${r[0].slice(0, 4)}` : undefined,
                            }}
                            className="text-rw-muted hover:text-rw-accent hover:underline"
                            title={tl("Compare")}
                          >
                            vs
                          </HubLink>
                          <HubLink
                            to={{
                              kind: "team",
                              slug: r[5] || resolveTeamAlias(r[4]) || prettySlug(r[4]),
                              query: new URLSearchParams({
                                ...(r[2] ? { p: `e:${r[2]}` } : /^\d{4}/.test(r[0]) ? { p: `y${r[0].slice(0, 4)}` } : {}),
                                champ: resolveChampSlug(canonical),
                                ...(who?.u ? { player: who.u } : {}),
                                q: [t.u, who?.u].filter(Boolean).join(","),
                              }).toString(),
                            }}
                            className="shrink-0 hover:opacity-80"
                            title={r[4]}
                          >
                            <TeamLogo name={r[4]} size={13} />
                          </HubLink>
                          <TeamLink
                            name={r[4]}
                            u={r[5] || resolveTeamAlias(r[4])}
                            query={new URLSearchParams({
                              ...(r[2] ? { p: `e:${r[2]}` } : /^\d{4}/.test(r[0]) ? { p: `y${r[0].slice(0, 4)}` } : {}),
                              champ: resolveChampSlug(canonical),
                              ...(who?.u ? { player: who.u } : {}),
                              q: [t.u, who?.u].filter(Boolean).join(","),
                            }).toString()}
                          />
                          {roleStr && (
                            <span>
                              ·{" "}
                              <HubLink
                                to={{
                                  kind: "finder",
                                  query: `team=${encodeURIComponent(t.u)}&vs=${encodeURIComponent(r[5] || resolveTeamAlias(r[4]) || prettySlug(r[4]))}${
                                    who?.u ? `&player=${encodeURIComponent(who.u)}` : ""
                                  }&champ=${encodeURIComponent(resolveChampSlug(canonical))}${otherPicks[0] ? `&vschamp=${encodeURIComponent(resolveChampSlug(otherPicks[0]))}` : ""}&role=${encodeURIComponent(roleStr)}${
                                    r[2] ? `&event=${encodeURIComponent(r[2])}` : ""
                                  }${/^\d{4}/.test(r[0]) ? `&year=${r[0].slice(0, 4)}` : ""}`,
                                }}
                                className="hover:text-rw-accent hover:underline"
                              >
                                {roleName(roleStr)}
                              </HubLink>
                            </span>
                          )}
                        </span>{" "}
                        <span className="text-rw-muted truncate">
                          ·{" "}
                          <EventLink
                            name={r[3]}
                            u={r[2]}
                            query={new URLSearchParams({
                              q: [t.u, r[5] || resolveTeamAlias(r[4]) || prettySlug(r[4]), who?.u].filter(Boolean).join(","),
                              champ: resolveChampSlug(canonical),
                              ...(who?.u ? { player: who.u } : {}),
                            }).toString()}
                            className="text-rw-muted hover:text-rw-accent hover:underline"
                          />
                        </span>
                      </span>
                    </span>
                    <span className="flex items-center gap-2 shrink-0 text-rw-muted">
                      {!hide && e.gd15 != null &&
                        (r[1] ? (
                          <HubLink
                            to={{ kind: "match", slug: r[1] }}
                            className={`hidden sm:inline font-mono text-[10px] tabular-nums hover:underline ${e.gd15 >= 0 ? "text-rw-teal" : "text-rw-red"}`}
                            title={tl("Average lead over the lane opponent at 15 minutes")}
                          >
                            GD@15 {e.gd15 > 0 ? "+" : ""}
                            {e.gd15}
                          </HubLink>
                        ) : (
                          <span
                            className={`hidden sm:inline font-mono text-[10px] tabular-nums ${e.gd15 >= 0 ? "text-rw-teal" : "text-rw-red"}`}
                            title={tl("Average lead over the lane opponent at 15 minutes")}
                          >
                            GD@15 {e.gd15 > 0 ? "+" : ""}
                            {e.gd15}
                          </span>
                        ))}
                      {otherPicks.length > 0 && (
                        <span className="hidden md:flex items-center gap-0.5" title={tl("Picks")}>
                          {otherPicks.map((oc, oi) => (
                            <button
                              key={`${oc}-${oi}`}
                              type="button"
                              onClick={() => onSelectChamp(oc)}
                              title={champName(oc)}
                              className="hover:opacity-80"
                            >
                              <ChampIcon name={oc} size={15} />
                            </button>
                          ))}
                        </span>
                      )}
                      {r[1] ? (
                        <HubLink to={{ kind: "match", slug: r[1] }} className="hover:text-rw-text hover:underline">
                          {fmtDate(r[0])}
                        </HubLink>
                      ) : (
                        fmtDate(r[0])
                      )}
                      {r[1] && (
                        <HubLink to={{ kind: "match", slug: r[1] }} className="text-rw-accent hover:underline">
                          {tl("Details")}
                        </HubLink>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
            {filtered.length > limit && (
              <button type="button" onClick={() => setLimit((x) => x + 50)} className="text-[11px] text-rw-accent hover:underline">
                {tl("Show more ({n} left)", { n: filtered.length - limit })}
              </button>
            )}
          </div>
        )}
      </div>
    </Section>
  );
};

const EventRow: React.FC<{ x: HubTeam["events"][number]; t: HubTeam }> = ({ x, t }) => {
  const [hidden, reveal] = useHidden(`team-event:${x.e}`, x.date);
  const teamName = t.name;
  const teamSlug = t.u;
  const evYr = /^\d{4}/.test(x.date) ? x.date.slice(0, 4) : "";
  const yrRoster = (evYr ? t.roster.find((r) => r.y === evYr) : undefined) || t.roster[0];
  const rPlayers = [...new Set((yrRoster?.p || []).map((p) => p.u || resolvePlayerSlug(p.n)).filter(Boolean))].slice(0, 2);
  const opp0Slug = t.opps.map((o) => o.u || resolveTeamAlias(o.n) || prettySlug(o.n)).find((s) => s && s !== teamSlug);
  const c0Slug = t.champs[0]?.c ? resolveChampSlug(t.champs[0].c) : undefined;
  const c1Slug = t.champs.map((c) => resolveChampSlug(c.c)).find((s) => s && s !== c0Slug);
  const finderQuery = new URLSearchParams({
    team: teamSlug,
    ...(opp0Slug ? { vs: opp0Slug } : {}),
    ...(rPlayers[0] ? { player: rPlayers[0] } : {}),
    ...(rPlayers[1] ? { vsplayer: rPlayers[1] } : {}),
    ...(c0Slug ? { champ: c0Slug } : {}),
    ...(c1Slug ? { vschamp: c1Slug } : {}),
    ...(t.rating?.league ? { league: resolveLeagueSlug(t.rating.league) || t.rating.league } : {}),
    event: x.e || prettySlug(x.en),
    ...(evYr ? { year: evYr } : {}),
  }).toString();
  const evLinkQuery = new URLSearchParams({
    q: [teamSlug, opp0Slug].filter(Boolean).join(","),
    team: teamSlug,
    ...(opp0Slug ? { vs: opp0Slug } : {}),
    ...(c0Slug ? { champ: c0Slug } : {}),
    ...(c1Slug ? { vschamp: c1Slug } : {}),
    ...(rPlayers[0] ? { player: rPlayers[0] } : {}),
    ...(rPlayers[1] ? { vsplayer: rPlayers[1] } : {}),
  }).toString();
  const evStatsQuery = new URLSearchParams({
    p: x.e ? `e:${x.e}` : `y${x.date.slice(0, 4)}`,
    ...(opp0Slug ? { vs: opp0Slug, q: opp0Slug } : {}),
    ...(rPlayers[0] ? { player: rPlayers[0] } : {}),
    ...(rPlayers[1] ? { vsplayer: rPlayers[1] } : {}),
    ...(c0Slug ? { champ: c0Slug } : {}),
    ...(c1Slug ? { vschamp: c1Slug } : {}),
  }).toString();
  return (
    <tr className="border-t border-rw-border">
      <td className={`${td} max-w-[14rem] truncate`} data-sort={x.en}>
        <EventLink name={x.en} u={x.e} query={evLinkQuery} />
        {x.as && x.as !== teamName && (
          <>
            {" "}
            <HubLink
              to={{ kind: "team", slug: teamSlug, tab: "stats", query: evStatsQuery }}
              className="text-rw-muted text-[10px] hover:text-rw-accent hover:underline"
            >
              {tl("as {name}", { name: x.as })}
            </HubLink>
          </>
        )}
      </td>
      <td
        className={`${td} ${x.pl === "1" ? "text-rw-accent font-bold" : "text-rw-sub"}`}
        data-sort={hidden ? 999 : parseInt(x.pl || "999", 10) || 999}
      >
        {hidden ? (
          <RevealButton onReveal={reveal} small />
        ) : x.pl && x.e ? (
          <HubLink to={{ kind: "event", slug: x.e, query: evLinkQuery }} className="hover:text-rw-accent hover:underline">
            {x.pl}
          </HubLink>
        ) : (
          x.pl || "–"
        )}
      </td>
      <td className={`${td} text-rw-sub`} data-sort={hidden ? x.sg : x.sg ? x.sw / x.sg : 0}>
        {hidden ? (
          "–"
        ) : x.sg > 0 ? (
          <HubLink to={{ kind: "finder", query: finderQuery }} className="hover:opacity-85" title={tl("Game finder")}>
            <WinBar w={x.sw} g={x.sg} showRecord />
          </HubLink>
        ) : (
          "–"
        )}
      </td>
      <td className={`${td} text-rw-sub`} data-sort={hidden ? x.g : x.g ? x.w / x.g : 0}>
        {hidden ? (
          "–"
        ) : x.g > 0 ? (
          <HubLink to={{ kind: "finder", query: finderQuery }} className="hover:opacity-85" title={tl("Game finder")}>
            <WinBar w={x.w} g={x.g} showRecord />
          </HubLink>
        ) : (
          "–"
        )}
      </td>
      <td className={`${td} text-rw-muted`} data-sort={x.usd && !hidden ? x.usd : 0}>
        {x.usd && !hidden ? (
          x.e ? (
            <HubLink to={{ kind: "event", slug: x.e, query: evLinkQuery }} className="hover:text-rw-accent hover:underline">
              {fmtUsd(x.usd)}
            </HubLink>
          ) : (
            fmtUsd(x.usd)
          )
        ) : (
          ""
        )}
      </td>
    </tr>
  );
};

/** Visual playstyle & early-game DNA card on the Team Overview tab, with 16:9 card export. */
const TeamPlaystyleOverview: React.FC<{ t: HubTeam }> = ({ t }) => {
  const [rows, setRows] = useState<TeamGameRow[] | null>(null);
  useEffect(() => {
    let alive = true;
    setRows(null);
    const load = t.g2y ? loadTeamGames2y(t.u) : loadTeamGames(t.u);
    load
      .catch(() => (t.g2y ? loadTeamGames(t.u).catch(() => [] as TeamGameRow[]) : ([] as TeamGameRow[])))
      .then((res) => alive && setRows(res));
    return () => {
      alive = false;
    };
  }, [t.u, t.g2y]);

  const { periodRows, periodLabel } = useMemo(() => {
    if (!rows || !rows.length) return { periodRows: [] as TeamGameRow[], periodLabel: "" };
    const latestYear = latestYearRow(t.years)?.y;
    if (latestYear) {
      const yRows = rows.filter((r) => r[0].startsWith(latestYear));
      if (yRows.length >= 12) return { periodRows: yRows, periodLabel: `${latestYear} · ${yRows.length}G` };
    }
    const recent = rows.slice(0, 50);
    return { periodRows: recent, periodLabel: `${recent.length}G` };
  }, [rows, t.years]);

  const agg = useMemo(() => (periodRows.length ? teamAgg(periodRows) : null), [periodRows]);
  const tags = useMemo(() => (agg ? playstyleTags(agg) : []), [agg]);
  const fresh = periodRows.map((r) => r[0]).find((d) => isFresh(d));
  const [hidden, reveal] = useHidden(`team-playstyle:${t.u}`, fresh);

  if (!agg || agg.g < 10 || !agg.tl || agg.tl.n < 6) return null;
  const e = agg.tl;
  const signedVal = (v: number | null | undefined) => (v == null ? "–" : `${v > 0 ? "+" : ""}${fmtNum(v)}`);
  const pctVal = (v: number | null | undefined) => (v == null ? "–" : `${fmtDec(v)}%`);

  const metrics: { label: string; value: string; sub?: string; pct: number; good?: boolean }[] = [
    {
      label: "GD@15",
      value: signedVal(e.gd15),
      sub: `@10 ${signedVal(e.gd10)} · @20 ${signedVal(e.gd20)}`,
      pct: e.gd15 == null ? 50 : Math.max(8, Math.min(96, ((e.gd15 + 1500) / 3000) * 100)),
      good: e.gd15 != null ? e.gd15 >= 0 : undefined,
    },
    {
      label: tl("Ahead at 15"),
      value: pctVal(e.lead15),
      sub: tl("Win {a} ahead · {b} behind", {
        a: winRate(e.ahead[1], e.ahead[0]),
        b: winRate(e.behind[1], e.behind[0]),
      }),
      pct: e.lead15 ?? 50,
      good: e.lead15 != null ? e.lead15 >= 50 : undefined,
    },
    {
      label: tl("First blood"),
      value: pctVal(e.fb),
      pct: e.fb ?? 50,
      good: e.fb != null ? e.fb >= 50 : undefined,
    },
    {
      label: tl("First tower"),
      value: pctVal(e.ft),
      pct: e.ft ?? 50,
      good: e.ft != null ? e.ft >= 50 : undefined,
    },
    {
      label: tl("First dragon"),
      value: pctVal(e.fd),
      pct: e.fd ?? 50,
      good: e.fd != null ? e.fd >= 50 : undefined,
    },
    {
      label: "CKPM",
      value: agg.ckpm == null ? "–" : fmtDec(agg.ckpm, 2),
      sub: agg.min != null ? tl("{n} min on average", { n: fmtDec(agg.min, 1) }) : tl("Kills per minute, both teams"),
      pct: agg.ckpm == null ? 50 : Math.max(10, Math.min(96, (agg.ckpm / 1.5) * 100)),
    },
  ];

  return (
    <Section
      title={`${tl("Playstyle")} · ${tl("Early game")}`}
      right={
        hidden ? (
          <RevealButton onReveal={reveal} small />
        ) : (
          <span className="flex flex-wrap items-center gap-2 text-[11px]" data-nocapture="1">
            {(() => {
              const latestYr = /^\d{4}/.test(periodLabel) ? periodLabel.slice(0, 4) : undefined;
              const lgSlug = t.rating?.league ? resolveLeagueSlug(t.rating.league) || t.rating.league : undefined;
              const opp0Slug = t.opps.map((o) => o.u || resolveTeamAlias(o.n) || prettySlug(o.n)).find((s) => s && s !== t.u);
              const topChamp = agg.picks[0]?.[0] ? resolveChampSlug(agg.picks[0][0]) : undefined;
              const topChamp2 = agg.picks.map(([c]) => resolveChampSlug(c)).find((s) => s && s !== topChamp);
              const qChamps = [topChamp, topChamp2].filter(Boolean).join(",");
              const yrRoster = (latestYr ? t.roster.find((r) => r.y === latestYr) : undefined) || t.roster[0];
              const rPlayers = [...new Set((yrRoster?.p || []).map((x) => x.u || resolvePlayerSlug(x.n)).filter(Boolean))].slice(0, 2);
              const p0Slug = rPlayers[0];
              const p1Slug = rPlayers[1];
              return (
                <>
                  <span className="text-rw-muted font-mono">{periodLabel}</span>
                  <HubLink to={{ kind: "prep", a: t.u, ...(opp0Slug ? { b: opp0Slug } : {}), ...(latestYr ? { period: `y${latestYr}` } : {}) }} className="text-rw-accent hover:underline">
                    {tl("Match prep")} →
                  </HubLink>
                  {topChamp && (
                    <HubLink
                      to={{
                        kind: "counters",
                        query: new URLSearchParams({
                          champ: topChamp,
                          ...(topChamp2 ? { vs: topChamp2 } : {}),
                          ...(p0Slug ? { player: p0Slug } : {}),
                          ...(p1Slug ? { vsplayer: p1Slug } : {}),
                          team: t.u,
                          ...(opp0Slug ? { vsteam: opp0Slug } : {}),
                          ...(lgSlug ? { league: lgSlug } : {}),
                          ...(latestYr ? { patch: `y${latestYr}`, year: latestYr } : {}),
                        }).toString(),
                      }}
                      className="text-rw-accent hover:underline"
                    >
                      {tl("Counters")} →
                    </HubLink>
                  )}
                  <HubLink
                    to={{ kind: "draft", query: `teams=${encodeURIComponent(t.u)}${opp0Slug ? `,${encodeURIComponent(opp0Slug)}` : ""}${p0Slug ? `&player=${encodeURIComponent(p0Slug)}` : ""}${p1Slug ? `&vsplayer=${encodeURIComponent(p1Slug)}` : ""}${yrRoster?.p[0]?.r ? `&role=${encodeURIComponent(yrRoster.p[0].r)}` : ""}${lgSlug ? `&league=${encodeURIComponent(lgSlug)}` : ""}${qChamps ? `&champ=${encodeURIComponent(qChamps)}` : ""}${latestYr ? `&p=y${encodeURIComponent(latestYr)}` : ""}` }}
                    className="text-rw-accent hover:underline"
                  >
                    {tl("Draft board")} →
                  </HubLink>
                  <HubLink to={{ kind: "compare", mode: "team", a: t.u, ...(opp0Slug ? { b: opp0Slug } : {}), ...(latestYr ? { period: `y${latestYr}` } : {}) }} className="text-rw-accent hover:underline">
                    {tl("Compare")} →
                  </HubLink>
                  <HubLink
                    to={{
                      kind: "rankings",
                      query: new URLSearchParams({
                        ...(lgSlug ? { league: lgSlug } : {}),
                        q: [t.u, opp0Slug, ...rPlayers].filter(Boolean).join(","),
                      }).toString(),
                    }}
                    className="text-rw-sub hover:text-rw-accent hover:underline"
                  >
                    {tl("Power rankings")} →
                  </HubLink>
                  <HubLink
                    to={{
                      kind: "tiers",
                      query:
                        new URLSearchParams({
                          team: t.u,
                          ...(opp0Slug ? { vs: opp0Slug } : {}),
                          ...(p0Slug ? { player: p0Slug } : {}),
                          ...(p1Slug ? { vsplayer: p1Slug } : {}),
                          ...(yrRoster?.p[0]?.r ? { role: yrRoster.p[0].r } : {}),
                          ...(lgSlug ? { scope: lgSlug, league: lgSlug } : {}),
                          ...(latestYr ? { key: `y${latestYr}`, year: latestYr } : {}),
                          ...(qChamps ? { q: qChamps } : {}),
                        }).toString() || undefined,
                    }}
                    className="text-rw-sub hover:text-rw-accent hover:underline"
                  >
                    {tl("Pro tier list")} →
                  </HubLink>
                  <HubLink
                    to={{
                      kind: "items",
                      query: new URLSearchParams({
                        team: t.u,
                        ...(opp0Slug ? { vs: opp0Slug } : {}),
                        ...(p0Slug ? { player: p0Slug } : {}),
                        ...(p1Slug ? { vsplayer: p1Slug } : {}),
                        ...(topChamp ? { champ: topChamp } : {}),
                        ...(topChamp2 ? { vschamp: topChamp2 } : {}),
                        ...(lgSlug ? { league: lgSlug } : {}),
                        ...(latestYr ? { year: latestYr } : {}),
                      }).toString(),
                    }}
                    className="text-rw-sub hover:text-rw-accent hover:underline"
                  >
                    {tl("Item history")} →
                  </HubLink>
                  <HubLink
                    to={{
                      kind: "finder",
                      query: new URLSearchParams({
                        team: t.u,
                        ...(opp0Slug ? { vs: opp0Slug } : {}),
                        ...(p0Slug ? { player: p0Slug } : {}),
                        ...(p1Slug ? { vsplayer: p1Slug } : {}),
                        ...(topChamp ? { champ: topChamp } : {}),
                        ...(topChamp2 ? { vschamp: topChamp2 } : {}),
                        ...(lgSlug ? { league: lgSlug } : {}),
                        ...(latestYr ? { year: latestYr } : {}),
                      }).toString(),
                    }}
                    className="text-rw-sub hover:text-rw-accent hover:underline"
                  >
                    {tl("Game finder")} →
                  </HubLink>
                  <HubLink
                    to={{
                      kind: "leaders",
                      query: new URLSearchParams({
                        team: t.u,
                        ...(opp0Slug ? { vs: opp0Slug } : {}),
                        ...(p0Slug ? { player: p0Slug } : {}),
                        ...(p1Slug ? { vsplayer: p1Slug } : {}),
                        ...(yrRoster?.p[0]?.r ? { role: yrRoster.p[0].r } : {}),
                        ...(lgSlug ? { league: lgSlug } : {}),
                        ...(latestYr ? { year: latestYr } : {}),
                        ...(topChamp ? { champ: topChamp } : {}),
                        ...(topChamp2 ? { vschamp: topChamp2 } : {}),
                        q: [t.u, opp0Slug, ...rPlayers].filter(Boolean).join(","),
                      }).toString(),
                    }}
                    className="text-rw-sub hover:text-rw-accent hover:underline"
                  >
                    {tl("Player leaderboards")} →
                  </HubLink>
                  <HubLink
                    to={{
                      kind: "team",
                      slug: t.u,
                      tab: "stats",
                      query: new URLSearchParams({
                        ...(latestYr ? { p: `y${latestYr}` } : {}),
                        ...(opp0Slug ? { vs: opp0Slug, q: opp0Slug } : {}),
                        ...(p0Slug ? { player: p0Slug } : {}),
                        ...(p1Slug ? { vsplayer: p1Slug } : {}),
                        ...(topChamp ? { champ: topChamp } : {}),
                        ...(topChamp2 ? { vschamp: topChamp2 } : {}),
                      }).toString() || undefined,
                    }}
                    className="text-rw-accent hover:underline font-semibold"
                  >
                    {tl("Stats")} · {tl("Open →")}
                  </HubLink>
                </>
              );
            })()}
            <SectionCard
              section={tl("Playstyle")}
              name={t.name}
              sub={periodLabel}
              rows={() =>
                [
                  ...tags.map((x) => ({ team: t.name, label: x.tag, sub: x.why, win: x.good })),
                  ...metrics.map((m) => ({ team: t.name, label: m.label, sub: m.sub, value: m.value, win: m.good })),
                ].map((r, idx) => ({ rank: idx + 1, ...r }))
              }
            />
          </span>
        )
      }
      share={`${t.u}-playstyle`}
    >
      {hidden ? (
        <p className="text-[11px] text-rw-muted italic">{tl("Hidden while spoiler mode is on.")}</p>
      ) : (
        <div className="space-y-2.5">
          {(() => {
            const pOpp0 = t.opps.map((o) => o.u || resolveTeamAlias(o.n) || prettySlug(o.n)).find((s) => s && s !== t.u);
            const pTopC = agg.picks[0]?.[0] ? resolveChampSlug(agg.picks[0][0]) : undefined;
            const pTopC2 = agg.picks.map(([c]) => resolveChampSlug(c)).find((s) => s && s !== pTopC);
            const pYrRoster = (/^\d{4}/.test(periodLabel) ? t.roster.find((r) => r.y === periodLabel.slice(0, 4)) : undefined) || t.roster[0];
            const pRPlayers = [...new Set((pYrRoster?.p || []).map((x) => x.u || resolvePlayerSlug(x.n)).filter(Boolean))].slice(0, 2);
            const pStatsQ =
              new URLSearchParams({
                ...(/^\d{4}/.test(periodLabel) ? { p: `y${periodLabel.slice(0, 4)}` } : {}),
                ...(pOpp0 ? { vs: pOpp0, q: pOpp0 } : {}),
                ...(pRPlayers[0] ? { player: pRPlayers[0] } : {}),
                ...(pRPlayers[1] ? { vsplayer: pRPlayers[1] } : {}),
                ...(pTopC ? { champ: pTopC } : {}),
                ...(pTopC2 ? { vschamp: pTopC2 } : {}),
              }).toString() || undefined;
            return (
              <>
                {tags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {tags.map((x) => (
                      <HubLink
                        key={x.tag}
                        to={{ kind: "team", slug: t.u, tab: "stats", ...(pStatsQ ? { query: pStatsQ } : {}) }}
                        title={x.why}
                        className={`px-2.5 py-1 rounded-full border text-[11px] hover:border-rw-accent/60 transition-colors ${
                          x.good === true
                            ? "border-rw-teal/60 bg-rw-teal/10 text-rw-teal"
                            : x.good === false
                              ? "border-rw-red/60 bg-rw-red/10 text-rw-red"
                              : "border-rw-border bg-rw-bg/60 text-rw-sub"
                        }`}
                      >
                        <span className="font-semibold">{x.tag}</span> <span className="text-rw-muted">· {x.why}</span>
                      </HubLink>
                    ))}
                  </div>
                )}
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                  {metrics.map((m) => (
                    <HubLink
                      key={m.label}
                      to={{ kind: "team", slug: t.u, tab: "stats", ...(pStatsQ ? { query: pStatsQ } : {}) }}
                      className="rounded-lg border border-rw-border bg-rw-bg/50 px-2.5 py-2 flex flex-col justify-between gap-1.5 hover:border-rw-accent/55 hover:bg-rw-raised/40 transition-colors"
                    >
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-rw-muted truncate">{m.label}</div>
                  <div
                    className={`mt-0.5 text-sm font-bold font-mono tabular-nums ${
                      m.good === true ? "text-rw-teal" : m.good === false ? "text-rw-red" : "text-rw-text"
                    }`}
                  >
                    {m.value}
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="h-1.5 rounded-full bg-rw-raised overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        m.good === true ? "bg-rw-teal" : m.good === false ? "bg-rw-red/80" : "bg-rw-accent"
                      }`}
                      style={{ width: `${Math.round(m.pct)}%` }}
                    />
                  </div>
                  {m.sub && <div className="text-[10px] text-rw-muted truncate" title={m.sub}>{m.sub}</div>}
                </div>
                    </HubLink>
                  ))}
                </div>
              </>
            );
          })()}
          {tags.length > 0 && (
            <p className="text-[10px] text-rw-muted">{tl("Compared with every pro team season since 2024: a label means the top or bottom fifth.")}</p>
          )}
        </div>
      )}
    </Section>
  );
};

const CopyTeamPost: React.FC<{ t: HubTeam }> = ({ t }) => {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const copy = () => {
    const lines: string[] = [
      `${t.name}${t.region ? ` (${regionName(t.region, t.region)})` : ""}`,
      `${tl("Games")}: ${t.w}–${t.g - t.w} (${winRate(t.w, t.g)}) · ${tl("Series")}: ${t.sw}–${t.sg - t.sw} (${winRate(t.sw, t.sg)})`,
    ];
    if (t.rating) {
      lines.push(`${tl("Power ranking")}: #${t.rating.rank ?? t.rating.lrank} (${t.rating.r})`);
    }
    if (t.titles.length > 0) {
      lines.push(`🏆 ${tl("Titles")}: ${t.titles.length}`);
    }
    if (t.roster[0]?.p.length) {
      lines.push(`${tl("Roster")} (${t.roster[0].y}): ${t.roster[0].p.slice(0, 5).map((p) => p.n).join(" · ")}`);
    }
    lines.push(hubShareUrl({ kind: "team", slug: t.u }));
    navigator.clipboard
      .writeText(lines.join("\n"))
      .then(() => {
        setState("copied");
        setTimeout(() => setState("idle"), 2000);
      })
      .catch(() => {
        setState("failed");
        setTimeout(() => setState("idle"), 2400);
      });
  };
  return (
    <button type="button" onClick={copy} className={heroBtn()} title={tl("Copy post")}>
      {state === "copied" ? tl("Copied") : state === "failed" ? tl("Couldn't copy") : tl("Copy post")}
    </button>
  );
};

const CopyTeamChampPost: React.FC<{
  team: HubTeam;
  champ: string;
  totalG: number;
  totalW: number;
  avgGd15: number | null;
  players: { n: string; r: string; g: number; w: number }[];
}> = ({ team, champ, totalG, totalW, avgGd15, players }) => {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const copy = () => {
    const lines: string[] = [
      `${team.name} · ${champName(champ)}`,
      `${tl("Games")}: ${totalW}–${totalG - totalW} (${winRate(totalW, totalG)})${avgGd15 != null ? ` · GD@15 ${avgGd15 > 0 ? "+" : ""}${avgGd15}` : ""}`,
    ];
    for (const pl of players.slice(0, 4)) {
      lines.push(`• ${pl.n}${pl.r ? ` (${roleName(pl.r)})` : ""}: ${pl.w}–${pl.g - pl.w} (${winRate(pl.w, pl.g)})`);
    }
    lines.push(hubShareUrl({ kind: "team", slug: team.u, tab: "champions", query: `champ=${encodeURIComponent(resolveChampSlug(champ))}` }));
    navigator.clipboard
      .writeText(lines.join("\n"))
      .then(() => {
        setState("copied");
        setTimeout(() => setState("idle"), 2000);
      })
      .catch(() => {
        setState("failed");
        setTimeout(() => setState("idle"), 2400);
      });
  };
  return (
    <button
      type="button"
      onClick={copy}
      className="px-2 py-0.5 rounded border border-rw-border bg-rw-bg text-[11px] text-rw-sub hover:text-rw-text hover:border-rw-accent/60"
      title={tl("Copy post")}
    >
      {state === "copied" ? tl("Copied") : state === "failed" ? tl("Couldn't copy") : tl("Copy post")}
    </button>
  );
};



