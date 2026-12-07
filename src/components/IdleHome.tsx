/**
 * The Live tab when nothing is on: something to read instead of an empty "no matches" strip. The latest results
 * (spoiler-safe: scores wait for Reveal in spoiler mode), the top of the power rankings, and the stats pages
 * people use most. Three of four visits ended on the home page before this (2026-10-26 logs).
 */
import React, { useMemo } from "react";
import { ArrowRight, BarChart3, Columns2, ClipboardList, EyeOff, Trophy } from "lucide-react";
import { Match, AppSettings } from "../types";
import { tl, tc, locale } from "../i18n";
import { isRevealed, setRevealed } from "../revealed";
import { navigateHub } from "../hub/route";
import { loadRatings, prettySlug, resolveLeagueSlug, resolveTeamAlias } from "../hub/data";

const teamSlug = (name?: string, code?: string) =>
  (name && resolveTeamAlias(name)) || (code && resolveTeamAlias(code)) || prettySlug(name || code || "");
import { findSeriesSlug } from "../hub/seriesLookup";
import { RIOT_PREFIX } from "../hub/riotMatch";
import { TeamLogo, useLoad } from "./hub/ui";
import { SectionCard } from "./hub/BroadcastCard";
import { MatchOverviewButton } from "./MatchOverviewButton";
import { MatchPrepButton } from "./MatchPrepButton";
import { clickable, OPEN_TAB_EVENT } from "../a11y";

const HEAD = "font-head text-[13px] font-bold uppercase tracking-[0.12em] text-rw-sub";

/** The latest finished series, newest first: scores shown only when spoiler mode is off or the match is revealed.
 *  `oneEvent`: every match is from the same event (the front page's event panel), so the league column is left out. */
export const LatestResults: React.FC<{ schedule: Match[]; settings: AppSettings; onSelectTab: (tab: "schedule") => void; oneEvent?: boolean }> = ({
  schedule,
  settings,
  onSelectTab,
  oneEvent,
}) => {
  const done = useMemo(
    () =>
      schedule
        .filter((m) => m.state === "completed" && m.team1Code !== "TBD" && m.team2Code !== "TBD")
        .sort((a, b) => b.startTimeUtc.localeCompare(a.startTimeUtc))
        .slice(0, 6),
    [schedule],
  );
  if (!done.length) return null;
  const when = (iso: string) => {
    const d = new Date(iso);
    const days = Math.round((Date.now() - d.getTime()) / 86400000);
    return days < 1 ? tl("Today") : days === 1 ? tl("Yesterday") : d.toLocaleDateString(locale(), { month: "short", day: "numeric" });
  };
  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h2 className={HEAD}>{tl("Latest results")}</h2>
        <div className="flex flex-wrap items-center justify-end gap-x-2.5 gap-y-1 min-w-0 max-w-full [&_button]:whitespace-nowrap">
          {!settings.spoilerMode && (
            <SectionCard
              section={tl("Latest results")}
              name={tl("Latest results")}
              rows={() =>
                done.map((m, idx) => ({
                  rank: idx + 1,
                  team: m.team1Score >= m.team2Score ? m.team1Name || m.team1Code : m.team2Name || m.team2Code,
                  label: `${m.team1Name} vs ${m.team2Name}`,
                  sub: `${m.leagueName} · ${when(m.startTimeUtc)}`,
                  value: `${m.team1Score}–${m.team2Score}`,
                  win: true,
                }))
              }
            />
          )}
          {done[0] && (
            <>
              <button
                type="button"
                onClick={() => {
                  const rawYr = done[0].startTimeUtc?.slice(0, 4);
                  const yr = rawYr && /^\d{4}$/.test(rawYr) ? rawYr : "";
                  navigateHub({
                    kind: "prep",
                    a: teamSlug(done[0].team1Name, done[0].team1Code),
                    b: teamSlug(done[0].team2Name, done[0].team2Code),
                    ...(yr ? { period: `y${yr}` } : {}),
                  });
                }}
                className="text-rw-sub hover:text-rw-accent hover:underline text-[11px] font-medium"
              >
                {tl("Match prep")}
              </button>
              <button
                type="button"
                onClick={() => {
                  const rawYr = done[0].startTimeUtc?.slice(0, 4);
                  const yr = rawYr && /^\d{4}$/.test(rawYr) ? rawYr : "";
                  navigateHub({
                    kind: "draft",
                    query: `teams=${encodeURIComponent(teamSlug(done[0].team1Name, done[0].team1Code))},${encodeURIComponent(teamSlug(done[0].team2Name, done[0].team2Code))}${yr ? `&p=y${encodeURIComponent(yr)}` : ""}`,
                  });
                }}
                className="text-rw-sub hover:text-rw-accent hover:underline text-[11px] font-medium"
              >
                {tl("Draft board")}
              </button>
              <button
                type="button"
                onClick={() => {
                  const rawYr = done[0].startTimeUtc?.slice(0, 4);
                  const yr = rawYr && /^\d{4}$/.test(rawYr) ? rawYr : "";
                  navigateHub({
                    kind: "compare",
                    mode: "team",
                    a: teamSlug(done[0].team1Name, done[0].team1Code),
                    b: teamSlug(done[0].team2Name, done[0].team2Code),
                    ...(yr ? { period: `y${yr}` } : {}),
                  });
                }}
                className="text-rw-sub hover:text-rw-accent hover:underline text-[11px] font-medium"
              >
                {tl("Compare")}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => {
              const lg = done[0] ? resolveLeagueSlug(done[0].leagueSlug || done[0].leagueName) : "";
              const q = new URLSearchParams({
                ...(lg ? { league: lg } : {}),
                ...(done[0]
                  ? {
                      q: `${teamSlug(done[0].team1Name, done[0].team1Code)},${teamSlug(done[0].team2Name, done[0].team2Code)}`,
                    }
                  : {}),
              }).toString();
              navigateHub({ kind: "rankings", ...(q ? { query: q } : {}) });
            }}
            className="text-rw-sub hover:text-rw-accent hover:underline text-[11px] font-medium"
          >
            {tl("Power rankings")}
          </button>
          <button
            type="button"
            onClick={() => {
              const rawYr = done[0]?.startTimeUtc?.slice(0, 4);
              const yr = rawYr && /^\d{4}$/.test(rawYr) ? rawYr : "";
              const lg = done[0] ? resolveLeagueSlug(done[0].leagueSlug || done[0].leagueName) : "";
              const q = new URLSearchParams({
                ...(lg ? { league: lg } : {}),
                ...(yr ? { year: yr } : {}),
                ...(done[0]
                  ? {
                      q: `${teamSlug(done[0].team1Name, done[0].team1Code)},${teamSlug(done[0].team2Name, done[0].team2Code)}`,
                    }
                  : {}),
              }).toString();
              navigateHub({ kind: "best", ...(q ? { query: q } : {}) });
            }}
            className="text-rw-sub hover:text-rw-accent hover:underline text-[11px] font-medium"
          >
            {tl("Best games")}
          </button>
          <button
            type="button"
            onClick={() => {
              const rawYr = done[0]?.startTimeUtc?.slice(0, 4);
              const yr = rawYr && /^\d{4}$/.test(rawYr) ? rawYr : "";
              const lg = done[0] ? resolveLeagueSlug(done[0].leagueSlug || done[0].leagueName) : "";
              const q = new URLSearchParams({
                ...(lg ? { league: lg } : {}),
              }).toString();
              navigateHub({ kind: "tournaments", ...(yr ? { year: yr } : {}), ...(q ? { query: q } : {}) });
            }}
            className="text-rw-sub hover:text-rw-accent hover:underline text-[11px] font-medium"
          >
            {tl("Tournaments")}
          </button>
          <button
            type="button"
            onClick={() => {
              const rawYr = done[0]?.startTimeUtc?.slice(0, 4);
              const yr = rawYr && /^\d{4}$/.test(rawYr) ? rawYr : "";
              const lg = done[0] ? resolveLeagueSlug(done[0].leagueSlug || done[0].leagueName) : "";
              const q = new URLSearchParams({
                ...(done[0]
                  ? {
                      team: teamSlug(done[0].team1Name, done[0].team1Code),
                      vs: teamSlug(done[0].team2Name, done[0].team2Code),
                    }
                  : {}),
                ...(lg ? { league: lg } : {}),
                ...(yr ? { year: yr } : {}),
              }).toString();
              navigateHub({ kind: "finder", ...(q ? { query: q } : {}) });
            }}
            className="text-rw-sub hover:text-rw-accent hover:underline text-[11px] font-medium"
          >
            {tl("Game finder")}
          </button>
          <button
            type="button"
            onClick={() => {
              const rawYr = done[0]?.startTimeUtc?.slice(0, 4);
              const yr = rawYr && /^\d{4}$/.test(rawYr) ? rawYr : "";
              const lg = done[0] ? resolveLeagueSlug(done[0].leagueSlug || done[0].leagueName) : "";
              const q = new URLSearchParams({
                ...(done[0]
                  ? {
                      team: teamSlug(done[0].team1Name, done[0].team1Code),
                      vs: teamSlug(done[0].team2Name, done[0].team2Code),
                    }
                  : {}),
                ...(lg ? { league: lg } : {}),
                ...(yr ? { year: yr } : {}),
              }).toString();
              navigateHub({ kind: "items", ...(q ? { query: q } : {}) });
            }}
            className="text-rw-sub hover:text-rw-accent hover:underline text-[11px] font-medium"
          >
            {tl("Item history")}
          </button>
          <button
            type="button"
            onClick={() => {
              const rawYr = done[0]?.startTimeUtc?.slice(0, 4);
              const yr = rawYr && /^\d{4}$/.test(rawYr) ? rawYr : "";
              const lg = done[0] ? resolveLeagueSlug(done[0].leagueSlug || done[0].leagueName) : "";
              const q = new URLSearchParams({
                ...(lg ? { league: lg } : {}),
                ...(yr ? { year: yr } : {}),
                ...(done[0]
                  ? {
                      q: `${teamSlug(done[0].team1Name, done[0].team1Code)},${teamSlug(done[0].team2Name, done[0].team2Code)}`,
                    }
                  : {}),
              }).toString();
              navigateHub({ kind: "leaders", ...(q ? { query: q } : {}) });
            }}
            className="text-rw-sub hover:text-rw-accent hover:underline text-[11px] font-medium"
          >
            {tl("Player leaderboards")}
          </button>
          <button
            type="button"
            onClick={() => {
              const rawYr = done[0]?.startTimeUtc?.slice(0, 4);
              const yr = rawYr && /^\d{4}$/.test(rawYr) ? rawYr : "";
              const lg = done[0] ? resolveLeagueSlug(done[0].leagueSlug || done[0].leagueName) : "";
              const q = new URLSearchParams({
                ...(lg ? { scope: lg, league: lg } : {}),
                ...(yr ? { key: `y${yr}`, year: yr } : {}),
              }).toString();
              navigateHub({ kind: "tiers", ...(q ? { query: q } : {}) });
            }}
            className="text-rw-sub hover:text-rw-accent hover:underline text-[11px] font-medium"
          >
            {tl("Pro tier list")}
          </button>
          <button type="button" onClick={() => onSelectTab("schedule")} className="text-rw-accent hover:underline text-[11px] font-medium">
            {tl("All results →")}
          </button>
        </div>
      </div>
      {/* why the scores are buttons: spoiler mode hides results until asked */}
      {settings.spoilerMode && done.some((m) => !isRevealed(`match:${m.matchId}`)) && (
        <p className="flex items-start gap-1.5 text-[11px] text-rw-sub">
          <EyeOff className="w-3.5 h-3.5 shrink-0 mt-px text-rw-accent" />
          <span>
            {tl("Spoiler mode is on, so scores stay hidden until you press Reveal.")}{" "}
            <button type="button" onClick={() => window.dispatchEvent(new CustomEvent(OPEN_TAB_EVENT, { detail: "settings" }))} className="text-rw-accent hover:underline">
              {tl("Turn it off in Settings")}
            </button>
          </span>
        </p>
      )}
      <ul className="divide-y divide-rw-border border border-rw-border rounded-xl bg-rw-panel rw-lit">
        {done.map((m) => {
          const shown = !settings.spoilerMode || isRevealed(`match:${m.matchId}`);
          const w1 = shown && m.team1Score > m.team2Score;
          const w2 = shown && m.team2Score > m.team1Score;
          const mYr = m.startTimeUtc?.slice(0, 4);
          const t1Slug = teamSlug(m.team1Name, m.team1Code);
          const t2Slug = teamSlug(m.team2Name, m.team2Code);
          return (
            <li key={m.matchId} className="flex items-center gap-2 px-3 py-2 text-xs min-w-0">
              {!oneEvent && (
                <button
                  type="button"
                  onClick={() =>
                    navigateHub({
                      kind: "league",
                      slug: resolveLeagueSlug(m.leagueSlug || m.leagueName),
                      ...(mYr && /^\d{4}$/.test(mYr) ? { year: mYr } : {}),
                      ...(t1Slug || t2Slug ? { query: `q=${encodeURIComponent([t1Slug, t2Slug].filter(Boolean).join(","))}` } : {}),
                    })
                  }
                  className="w-24 shrink-0 text-[11px] text-rw-muted hover:text-rw-accent hover:underline truncate text-left transition-colors"
                  title={m.leagueName}
                >
                  {m.leagueName}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  const q = new URLSearchParams({
                    ...(mYr && /^\d{4}$/.test(mYr) ? { p: `y${mYr}` } : {}),
                    ...(t2Slug ? { q: t2Slug } : {}),
                  }).toString();
                  navigateHub({
                    kind: "team",
                    slug: t1Slug,
                    ...(q ? { query: q } : {}),
                  });
                }}
                className={`flex-1 min-w-0 inline-flex items-center justify-end gap-2 text-right truncate hover:text-rw-accent hover:underline transition-colors ${w1 ? "font-bold text-rw-text" : "text-rw-sub"}`}
              >
                <span className="truncate">{m.team1Name}</span>
                <TeamLogo name={m.team1Name} code={m.team1Code} src={m.team1Image} size={20} className="shrink-0" />
              </button>
              {shown ? (
                <button
                  type="button"
                  onClick={() => {
                    findSeriesSlug(m)
                      .catch(() => null)
                      .then((slug) => navigateHub({ kind: "match", slug: slug || RIOT_PREFIX + m.matchId }));
                  }}
                  className="inline-flex flex-col items-center justify-center w-12 shrink-0 gap-0.5 hover:opacity-80"
                  title={tl("Details")}
                >
                  <span className="font-num tabular-nums font-bold text-rw-text hover:text-rw-accent hover:underline text-center leading-none">
                    {m.team1Score}–{m.team2Score}
                  </span>
                  {m.team1Score + m.team2Score > 0 && (
                    <span className="w-9 h-1 rounded-full bg-rw-border/70 overflow-hidden flex" aria-hidden="true">
                      <span
                        className={`h-full ${w1 ? "bg-rw-teal/85" : "bg-rw-sub/55"}`}
                        style={{ width: `${Math.round((m.team1Score / (m.team1Score + m.team2Score)) * 100)}%` }}
                      />
                      <span
                        className={`h-full ${w2 ? "bg-rw-teal/85" : "bg-rw-sub/35"}`}
                        style={{ width: `${100 - Math.round((m.team1Score / (m.team1Score + m.team2Score)) * 100)}%` }}
                      />
                    </span>
                  )}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setRevealed(`match:${m.matchId}`, true)}
                  className="w-12 shrink-0 text-[10px] rounded border border-rw-accent/50 text-rw-accent hover:bg-rw-accent/10 px-1 py-0.5"
                >
                  {tl("Reveal")}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  const q = new URLSearchParams({
                    ...(mYr && /^\d{4}$/.test(mYr) ? { p: `y${mYr}` } : {}),
                    ...(t1Slug ? { q: t1Slug } : {}),
                  }).toString();
                  navigateHub({
                    kind: "team",
                    slug: t2Slug,
                    ...(q ? { query: q } : {}),
                  });
                }}
                className={`flex-1 min-w-0 inline-flex items-center gap-2 text-left truncate hover:text-rw-accent hover:underline transition-colors ${w2 ? "font-bold text-rw-text" : "text-rw-sub"}`}
              >
                <TeamLogo name={m.team2Name} code={m.team2Code} src={m.team2Image} size={20} className="shrink-0" />
                <span className="truncate">{m.team2Name}</span>
              </button>
              {shown ? (
                <button
                  type="button"
                  onClick={() => {
                    findSeriesSlug(m)
                      .catch(() => null)
                      .then((slug) => navigateHub({ kind: "match", slug: slug || RIOT_PREFIX + m.matchId }));
                  }}
                  className="w-16 shrink-0 text-right text-[11px] text-rw-muted hover:text-rw-accent hover:underline"
                  title={tl("Details")}
                >
                  {when(m.startTimeUtc)}
                </button>
              ) : (
                <span className="w-16 shrink-0 text-right text-[11px] text-rw-muted">{when(m.startTimeUtc)}</span>
              )}
              <MatchPrepButton match={m} compact />
              {shown && <MatchOverviewButton match={m} compact />}
            </li>
          );
        })}
      </ul>
    </section>
  );
};

/** The five highest-rated teams right now, from the power rankings. */
const TopTeams: React.FC<{ onSelectTab: (tab: "stats") => void }> = ({ onSelectTab }) => {
  const ratings = useLoad(() => loadRatings().catch(() => null), []);
  const top = useMemo(() => (ratings.data?.teams || []).filter((t) => t[9] === 1).sort((a, b) => b[5] - a[5]).slice(0, 5), [ratings.data]);
  if (!top.length) return null;
  const topLg = top[0]?.[4] && (!top[1]?.[4] || top[1][4] === top[0][4]) ? resolveLeagueSlug(top[0][4]) : "";
  const open = (slug?: string) => {
    if (slug) {
      const rival = top.find((x) => x[0] !== slug)?.[0];
      navigateHub({ kind: "team", slug, ...(rival ? { query: `q=${encodeURIComponent(rival)}` } : {}) });
    } else {
      const q = [top[0]?.[0], top[1]?.[0]].filter(Boolean).join(",");
      navigateHub({ kind: "rankings", ...(q ? { query: `q=${encodeURIComponent(q)}` } : {}) });
    }
    onSelectTab("stats");
  };
  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h2 className={HEAD}>{tl("Power rankings")}</h2>
        <div className="flex flex-wrap items-center justify-end gap-x-2.5 gap-y-1 min-w-0 max-w-full [&_button]:whitespace-nowrap">
          {top.length >= 2 && (
            <>
              <button
                type="button"
                onClick={() => {
                  navigateHub({ kind: "prep", a: top[0][0], b: top[1][0] });
                  onSelectTab("stats");
                }}
                className="text-rw-sub hover:text-rw-accent hover:underline text-[11px] font-medium"
                title={tl("Match prep")}
              >
                {tl("Match prep")}
              </button>
              <button
                type="button"
                onClick={() => {
                  navigateHub({ kind: "draft", query: `teams=${encodeURIComponent(top[0][0])},${encodeURIComponent(top[1][0])}` });
                  onSelectTab("stats");
                }}
                className="text-rw-sub hover:text-rw-accent hover:underline text-[11px] font-medium"
                title={tl("Draft board")}
              >
                {tl("Draft board")}
              </button>
              <button
                type="button"
                onClick={() => {
                  navigateHub({ kind: "compare", mode: "team", a: top[0][0], b: top[1][0] });
                  onSelectTab("stats");
                }}
                className="text-rw-sub hover:text-rw-accent hover:underline text-[11px] font-medium"
                title={tl("Compare {a} and {b}", { a: top[0][1], b: top[1][1] })}
              >
                {tl("Compare")}
              </button>
              <button
                type="button"
                onClick={() => {
                  navigateHub({
                    kind: "finder",
                    query: `team=${encodeURIComponent(top[0][0])}&vs=${encodeURIComponent(top[1][0])}${topLg ? `&league=${encodeURIComponent(topLg)}` : ""}`,
                  });
                  onSelectTab("stats");
                }}
                className="text-rw-sub hover:text-rw-accent hover:underline text-[11px] font-medium"
                title={tl("Game finder")}
              >
                {tl("Game finder")}
              </button>
              <button
                type="button"
                onClick={() => {
                  navigateHub({
                    kind: "items",
                    query: `team=${encodeURIComponent(top[0][0])}&vs=${encodeURIComponent(top[1][0])}${topLg ? `&league=${encodeURIComponent(topLg)}` : ""}`,
                  });
                  onSelectTab("stats");
                }}
                className="text-rw-sub hover:text-rw-accent hover:underline text-[11px] font-medium"
                title={tl("Item history")}
              >
                {tl("Item history")}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => {
              const tq = [top[0]?.[0] || top[0]?.[1], top[1]?.[0] || top[1]?.[1]].filter(Boolean).join(",");
              const qStr = new URLSearchParams({
                ...(tq ? { q: tq } : {}),
                ...(topLg ? { league: topLg } : {}),
              }).toString();
              navigateHub({ kind: "leaders", ...(qStr ? { query: qStr } : {}) });
              onSelectTab("stats");
            }}
            className="text-rw-sub hover:text-rw-accent hover:underline text-[11px] font-medium"
          >
            {tl("Player leaderboards")}
          </button>
          <button
            type="button"
            onClick={() => {
              const bq = [top[0]?.[0] || top[0]?.[1], top[1]?.[0] || top[1]?.[1]].filter(Boolean).join(",");
              const qStr = new URLSearchParams({
                ...(bq ? { q: bq } : {}),
                ...(topLg ? { league: topLg } : {}),
              }).toString();
              navigateHub({ kind: "best", ...(qStr ? { query: qStr } : {}) });
              onSelectTab("stats");
            }}
            className="text-rw-sub hover:text-rw-accent hover:underline text-[11px] font-medium"
          >
            {tl("Best games")}
          </button>
          <button
            type="button"
            onClick={() => {
              navigateHub({
                kind: "tiers",
                ...(topLg ? { query: `scope=${encodeURIComponent(topLg)}&league=${encodeURIComponent(topLg)}` } : {}),
              });
              onSelectTab("stats");
            }}
            className="text-rw-sub hover:text-rw-accent hover:underline text-[11px] font-medium"
          >
            {tl("Pro tier list")}
          </button>
          <SectionCard
            section={tl("Power rankings")}
            name={tl("Power rankings")}
            rows={() =>
              top.map((t, i) => ({
                rank: String(i + 1),
                team: t[1],
                label: t[1],
                sub: t[10] || t[3] || "",
                value: String(Math.round(t[5])),
              }))
            }
          />
          <button type="button" onClick={() => open()} className="text-rw-accent hover:underline text-[11px] font-medium">
            {tl("Every team →")}
          </button>
        </div>
      </div>
      <ol className="border border-rw-border rounded-xl bg-rw-panel rw-lit divide-y divide-rw-border overflow-hidden">
        {(() => {
          const maxElo = Math.max(1500, ...top.map((t) => t[5]));
          const minElo = Math.min(1200, ...top.map((t) => t[5])) - 40;
          return top.map((t, i) => {
            const pct = Math.max(12, Math.min(100, Math.round(((t[5] - minElo) / Math.max(1, maxElo - minElo)) * 100)));
            return (
              <li key={t[0]} {...clickable(() => open(t[0]))} className="flex items-center gap-2.5 px-3 py-1.5 text-xs cursor-pointer hover:bg-rw-raised">
                <span className="w-4 text-rw-muted font-num tabular-nums">{i + 1}</span>
                <TeamLogo name={t[1]} code={t[2]} size={16} />
                <span className="font-semibold text-rw-text flex-1 min-w-0 truncate">{t[1]}</span>
                {t[4] || t[3] ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      navigateHub({
                        kind: "league",
                        slug: resolveLeagueSlug(t[4] || t[3]),
                        query: `q=${encodeURIComponent(t[0])}`,
                      });
                      onSelectTab("stats");
                    }}
                    className="text-[11px] text-rw-muted hover:text-rw-accent hover:underline"
                  >
                    {t[10] || t[3]}
                  </button>
                ) : (
                  <span className="text-[11px] text-rw-muted">{t[10] || t[3]}</span>
                )}
                <span className="inline-flex items-center justify-end gap-1.5 w-24 text-right">
                  <span className="hidden sm:inline-block w-10 h-1.5 rounded-full bg-rw-border/70 overflow-hidden" aria-hidden="true">
                    <span className="block h-full rounded-full bg-rw-accent/75" style={{ width: `${pct}%` }} />
                  </span>
                  <span className="font-num tabular-nums font-bold text-rw-accent w-10 text-right">{Math.round(t[5])}</span>
                </span>
              </li>
            );
          });
        })()}
      </ol>
    </section>
  );
};

/** Where to go from here: the stats pages people use most. */
const Explore: React.FC<{ onSelectTab: (tab: "stats") => void; worlds: boolean }> = ({ onSelectTab, worlds }) => {
  const go = (kind: "prep" | "compare" | "rankings" | "worlds" | "records") => {
    navigateHub({ kind });
    onSelectTab("stats");
  };
  const tiles: { kind: "prep" | "compare" | "rankings" | "worlds" | "records"; icon: React.ReactNode; title: string; sub: string }[] = [
    { kind: "prep", icon: <ClipboardList className="w-4 h-4" />, title: tl("Match prep"), sub: tl("Storylines, form and every lane for any two teams") },
    { kind: "compare", icon: <Columns2 className="w-4 h-4" />, title: tl("Compare"), sub: tl("Two or more teams or players side by side") },
    { kind: "rankings", icon: <BarChart3 className="w-4 h-4" />, title: tl("Power rankings"), sub: tl("Every team, every region, one scale") },
    worlds
      ? { kind: "worlds", icon: <Trophy className="w-4 h-4" />, title: tc("event", "Worlds"), sub: tl("Facts, the Swiss stage and the bracket picker") }
      : { kind: "records", icon: <Trophy className="w-4 h-4" />, title: tl("Records"), sub: tl("The biggest numbers in pro play since 2011") },
  ];
  return (
    <section className="space-y-2">
      <h2 className={HEAD}>{tl("Explore the stats")}</h2>
      <div className="grid gap-2 sm:grid-cols-2 @container">
        {tiles.map((t) => (
          <button
            key={t.kind}
            type="button"
            onClick={() => go(t.kind)}
            className="text-left rounded-xl border border-rw-border bg-rw-panel rw-lit hover:bg-rw-raised hover:border-rw-accent/50 px-3 py-2.5 flex items-start gap-3"
          >
            <span className="mt-0.5 text-rw-accent shrink-0">{t.icon}</span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-bold text-rw-text">{t.title}</span>
              <span className="block text-[11px] text-rw-sub leading-snug">{t.sub}</span>
            </span>
            <ArrowRight className="w-3.5 h-3.5 text-rw-muted shrink-0 mt-1" />
          </button>
        ))}
      </div>
    </section>
  );
};

export const IdleHome: React.FC<{
  schedule: Match[];
  settings: AppSettings;
  onSelectTab: (tab: "schedule" | "stats") => void;
}> = ({ schedule, settings, onSelectTab }) => {
  const worlds = useMemo(() => schedule.some((m) => resolveLeagueSlug(m.leagueSlug || m.leagueName) === "world-championship" || m.leagueSlug === "worlds"), [schedule]);
  return (
    <div className="space-y-6">
      <LatestResults schedule={schedule} settings={settings} onSelectTab={onSelectTab} />
      <Explore onSelectTab={onSelectTab} worlds={worlds} />
      <TopTeams onSelectTab={onSelectTab} />
    </div>
  );
};
