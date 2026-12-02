"""The stats build on the small test databases (make_fixture.py), in seconds instead of the full build's ~8 minutes:
the whole build runs (no downloads), then the data check (audit_data.py) reads what it wrote, and the files every
kind of page needs must be there. Catches a build that crashes or writes broken files before it reaches the server.

  py -3 scripts/stats/test/test_build.py            (exit 0 = good; --keep leaves the output folder for a look)
  py -3 scripts/stats/test/test_build.py --out DIR  (writes the stats into DIR and keeps them: CI serves them to the
                                                     web build for scripts/audit/smoke.mjs)
"""
import gzip
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
STATS = os.path.dirname(HERE)

# a file of every kind the app asks for, from the tournaments in the test database
EXPECT = [
    "latest.json",
    "{v}/hub/team/t1.json",
    "{v}/hub/player/faker.json",
    "{v}/hub/league/lol-champions-korea.json",
    "{v}/hub/event/worlds-2024-main-event.json",
    "{v}/hub/event/worlds-2026-play-in.json",
    "{v}/hub/ratings.json",
    "{v}/hub/records.json",
    "{v}/hub/records_new.json",
    "{v}/hub/weekly.json",
    "{v}/hub/rating.json",
    "{v}/hub/leagues.json",
    "{v}/hub/moves.json",
    "{v}/hub/titles.json",
    "{v}/hub/patches.json",
    "{v}/hub/csv/index.json",
    "{v}/hub/search/teams.json",
    "{v}/hub/search/players.json",
    "{v}/hub/seo/team.tsv",
    "{v}/hub/seo/player.tsv",
    "{v}/hub/seo/event.tsv",
    "{v}/hub/seo/game.tsv",
    "{v}/hub/seo/league.tsv",
    "{v}/hub/seo/champ.tsv",
]


def rating_check() -> str:
    """The player rating on one known game: the app's copy (src/__tests__/playerRating.test.ts) must agree."""
    sys.path.insert(0, STATS)
    import player_rating as pr

    base = {"2026|Mid": {"kp": [0.65, 0.15], "ds": [0.27, 0.06], "gs": [0.22, 0.03], "cs": [8.5, 1.2], "vs": [0.14, 0.04], "dpm": [0.08, 0.04]}}
    # [date, series, champion, k, d, a, won, team, opponent, event, role, event slug, cs, gold, damage, vision,
    #  minutes, team kills, team damage, team gold, team vision]
    row = ["2026-10-20", "s", "Ahri", 5, 1, 7, 1, "T1", "G2", "Worlds", "Mid", "w", 300, 14000, 25000, 40, 32, 18, 80000, 62000, 260]
    got = pr.rate(row, base, 1.2)
    if got != 7.2:
        return f"rating {got}, want 7.2"
    lost = pr.rate(row[:6] + [0] + row[7:], base, 1.2)
    if lost != 6.2:
        return f"rating in a loss {lost}, want 6.2"
    return ""


def copies_check() -> str:
    """Games the catalog has twice are found (build_stats.duplicates): VOD copies of a Leaguepedia series still in
    matches, and the catalog's own "duplicate of" exclusions; same-day rematches are not."""
    import sqlite3
    sys.path.insert(0, STATS)
    import build_stats

    con = sqlite3.connect(":memory:")
    con.execute("""CREATE TABLE all_games (match_id, game_number, overview_page, date_utc, team1, team2, winner,
                   stats_source, catalog_state, catalog_game_id)""")
    con.execute("CREATE TABLE matches (game_id)")
    con.execute("CREATE TABLE excluded_matches (game_id, match_id, game_number, exclude_reason)")
    gpl, day = "2015 GPL Summer", "2015-07-15 11:00:00"
    rows = [
        # the same series on Leaguepedia's two pages: Leaguepedia's scoreboard and the VOD copy
        ("GPL_Stage 1 W4_1", 1, gpl, day, "Mineski", "Bangkok Titans", "Bangkok Titans", "leaguepedia", "in_matches", "lp1"),
        ("GPL_Stage 1 W4_1", 2, gpl, "2015-07-15 12:00:00", "Bangkok Titans", "Mineski", "Bangkok Titans", "leaguepedia", "in_matches", "lp2"),
        ("GPL_Week 4_1", 1, gpl, day, "Mineski", "Bangkok Titans", "Bangkok Titans", "vod_recovered", "in_matches", "v1"),
        ("GPL_Week 4_1", 2, gpl, day, "Mineski", "Bangkok Titans", "Bangkok Titans", "vod_recovered", "in_matches", "v2"),
        # a tiebreaker the same day, both from Leaguepedia: a rematch
        ("GPL_Stage 1 W4_2", 1, gpl, day, "Saigon Jokers", "Mineski", "Mineski", "leaguepedia", "in_matches", "lp3"),
        ("GPL_Tiebreakers_1", 1, gpl, "2015-07-15 15:00:00", "Saigon Jokers", "Mineski", "Saigon Jokers", "leaguepedia", "in_matches", "lp4"),
        # a grand final after the winners' final, both from VODs: a rematch
        ("IPL_Winners Final_1", 1, "IPL", "2012-04-08 21:00:00", "TSM", "CLG", "CLG", "vod_recovered", "in_matches", "v3"),
        ("IPL_Grand Final_1", 1, "IPL", "2012-04-08 23:00:00", "TSM", "CLG", "TSM", "vod_recovered", "in_matches", "v4"),
        # a VOD series with a game Leaguepedia doesn't have: not a copy
        ("GPL_Stage 1 W4_3", 1, gpl, day, "ZOTAC United", "Full Louis", "Full Louis", "leaguepedia", "in_matches", "lp5"),
        ("GPL_Week 4_3", 1, gpl, day, "ZOTAC United", "Full Louis", "Full Louis", "vod_recovered", "in_matches", "v5"),
        ("GPL_Week 4_3", 2, gpl, day, "ZOTAC United", "Full Louis", "ZOTAC United", "vod_recovered", "in_matches", "v6"),
        # all_games out of date: it says both are in matches, but the catalog already left Leaguepedia's out
        ("GPL_Stage 1 W4_4", 1, gpl, day, "Hanoi Fate", "Mineski", "Hanoi Fate", "leaguepedia", "in_matches", "lp6"),
        ("GPL_Week 4_4", 1, gpl, day, "Hanoi Fate", "Mineski", "Hanoi Fate", "vod_recovered", "in_matches", "v7"),
        # the catalog's own decision: the Week page's copy left out as a duplicate, its series has nothing left
        ("GPL_Stage 1 W4_5", 1, gpl, day, "Go To Sleep", "Mineski", "Mineski", "leaguepedia", "in_matches", "lp7"),
        ("GPL_Week 4_5", 1, gpl, day, "Go To Sleep", "Mineski", "Mineski", "vod_recovered", "excluded", "v8"),
    ]
    con.executemany("INSERT INTO all_games VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", rows)
    con.executemany("INSERT INTO matches VALUES (?)", [(r[9],) for r in rows if r[9] not in ("lp6", "v8")])
    con.execute("INSERT INTO excluded_matches VALUES ('lp6', 'GPL_Stage 1 W4_4', 1, 'duplicate of v7')")
    con.execute("INSERT INTO excluded_matches VALUES ('v8', 'GPL_Week 4_5', 1, 'duplicate of lp7')")
    d = build_stats.duplicates(con)
    want_rows = {("GPL_Week 4_1", 1), ("GPL_Week 4_1", 2), ("GPL_Stage 1 W4_4", 1), ("GPL_Week 4_5", 1)}
    want_series = {"GPL_Week 4_1", "GPL_Stage 1 W4_4", "GPL_Week 4_5"}
    if d.copies != {"v1": "lp1", "v2": "lp2"} or d.rows != want_rows or d.series != want_series:
        return f"found copies {d.copies}, rows {sorted(d.rows)}, series {sorted(d.series)}"
    return ""


def data_fixes_check() -> str:
    """Known Leaguepedia same-side duplicate champion fixes in names.champ_name, patch normalization, and team canonicalization."""
    sys.path.insert(0, STATS)
    import build_stats
    import hub_util
    import names

    if hub_util.fix_patch("26.2", "2026-10-20") != "26.20" or hub_util.fix_patch("26.1", "2026-05-15") != "26.10":
        return "expected fix_patch to restore dropped trailing zeros for late-season 26.x patches"
    if hub_util.fix_patch("26.02", "2026-01-25") != "26.02" or hub_util.fix_patch("25.2", "2025-10-15") != "25.20":
        return "expected fix_patch to preserve 26.02 and normalize 25.2 -> 25.20"

    # OpTic Gaming (2018-2019 & 2027+), Immortals, and Dignitas remain distinct teams even if Leaguepedia marks slot swaps as "rebrand",
    # while true mergers (Clutch Gaming -> Dignitas) and multi-era stretches of the same brand stay united.
    synth_renames = [
        {"Date": "2019-10-09 00:00:00", "OriginalName": "OpTic Gaming", "NewName": "Immortals", "Verb": "rebrand"},
        {"Date": "2019-10-28 00:00:00", "OriginalName": "Clutch Gaming", "NewName": "Dignitas", "Verb": "rebrand"},
        {"Date": "2026-11-16 00:00:00", "OriginalName": "Dignitas", "NewName": "OpTic Gaming", "Verb": "rebrand"},
    ]
    synth_dates = {
        "Immortals": ["2016-06-01", "2020-06-01"],
        "OpTic Gaming": ["2018-06-01", "2027-02-01"],
        "Clutch Gaming": ["2018-06-01", "2019-10-01"],
        "Dignitas": ["2015-06-01", "2024-06-01"],
    }
    links = build_stats.rename_links(synth_renames)
    lin = build_stats.Lineage(links, synth_dates)
    spans = {}
    for nm, ds in synth_dates.items():
        if nm in lin.bounds:
            for dte in ds:
                k = lin.key(nm, dte)
                lo, hi = spans.get(k, (dte, dte))
                spans[k] = (min(lo, dte), max(hi, dte))
    lin.merge_strays(spans)
    lin.populated = set(spans)
    for brand in build_stats.MULTI_ERA_BRANDS:
        ks = [k for k in spans if k[0] == brand]
        for k in ks[1:]:
            lin._union(ks[0], k)
    f_imt_16, f_imt_20 = lin.team("Immortals", "2016-06-01"), lin.team("Immortals", "2020-06-01")
    f_opt_18, f_opt_27 = lin.team("OpTic Gaming", "2018-06-01"), lin.team("OpTic Gaming", "2027-02-01")
    f_cg, f_dig_15, f_dig_24 = lin.team("Clutch Gaming", "2018-06-01"), lin.team("Dignitas", "2015-06-01"), lin.team("Dignitas", "2024-06-01")
    if f_imt_16 != f_imt_20:
        return "expected Immortals 2016 and 2020 eras to stay one team"
    if f_opt_18 != f_opt_27:
        return "expected OpTic Gaming 2018 and 2027 eras to stay one team"
    if len({f_imt_16, f_opt_18, f_dig_24}) != 3:
        return f"expected OpTic, Immortals, and Dignitas to remain distinct ({f_opt_18}, {f_imt_16}, {f_dig_24})"
    if not (f_cg == f_dig_15 == f_dig_24):
        return "expected Clutch Gaming and both Dignitas eras to remain one team"

    if names.champ_name("Morgana", "Champions/2012 Season/Spring_Finals_1_G2", "Support") != "Janna":
        return "expected Janna for Champions 2012 Spring Finals G2 Support"
    if names.champ_name("Morgana", "Champions/2012 Season/Spring_Finals_1_G2", "Mid") != "Morgana":
        return "expected Morgana for Champions 2012 Spring Finals G2 Mid"
    if names.champ_name("Trundle", "LPL/2016 Season/Spring Season_Week 7_1_G1", "Support") is not None:
        return "expected None for duplicated Trundle Support in LPL 2016 Spring W7_1 G1"
    if names.canon_team("Royal Club", "2020-05-01", "LDL/2020 Season/Spring") != "Royal Club (RNG academy)":
        return "expected Royal Club (RNG academy) for 2020 LDL Royal Club"
    if names.canon_team("Royal Club", "2013-10-04", "Season 3 World Championship") != "Royal Club":
        return "expected Royal Club for 2013 Worlds Royal Club"
    if names.canon_team("Star Horn Royal Club", "2015-06-01", "2015 LSPL Summer") != "Star Horn Royal Club (RNG academy)":
        return "expected Star Horn Royal Club (RNG academy) for 2015 LSPL Star Horn Royal Club"
    if names.canon_team("Star Horn Royal Club", "2014-10-19", "2014 Season World Championship") != "Star Horn Royal Club":
        return "expected Star Horn Royal Club for 2014 Worlds Star Horn Royal Club"
    if names.canon_team("CLG Prime") != "Counter Logic Gaming" or names.canon_team("Team VDS") != "Victorious Demons":
        return "expected CLG Prime -> Counter Logic Gaming and Team VDS -> Victorious Demons"
    names.learn_team_case({"amigas pedrolo": 5, "Amigas Pedrolo": 5}, ["Amigas Pedrolo"])
    if names.canon_team("amigas pedrolo") != "Amigas Pedrolo":
        return "expected learn_team_case to canonicalize amigas pedrolo -> Amigas Pedrolo"
    return ""


def next_pro_check() -> str:
    """Verify pick_next_pro prefers scheduled Primary matches, falls back to Primary start dates, and skips qualifiers/showmatches."""
    sys.path.insert(0, STATS)
    import build_stats
    import hub

    top_leagues = {"LoL EMEA Championship", "LoL Champions Korea"}
    league_slug = {"LoL EMEA Championship": "lol-emea-championship", "LoL Champions Korea": "lol-champions-korea", "Asia Esports": "asia-esports"}
    short_map = {"G2 Esports": "G2", "Fnatic": "FNC"}
    team_slug = {"id_g2": "g2-esports", "id_fnc": "fnatic"}
    team_slugs_all = {"g2-esports", "fnatic"}
    team_of = lambda n, _y="2027": {"G2 Esports": "id_g2", "Fnatic": "id_fnc"}.get(n, n)
    short_of = lambda n: short_map.get(n)
    is_show_fn = lambda op, tn: build_stats.SHOWMATCH_NAME.search((op or "") + " " + (tn or "")) is not None

    lp_tourn = {
        "Qualifier/2027": {"Name": "EMEA Qualifier", "DateStart": "2026-12-01", "League": "LoL EMEA Championship", "Region": "EMEA", "TournamentLevel": "Primary", "IsQualifier": 1},
        "Show/2026": {"Name": "Red Bull Showmatch 2026", "DateStart": "2026-12-05", "League": "Showmatch", "Region": "International", "TournamentLevel": "Showmatch", "IsQualifier": 0},
        "Secondary/2026": {"Name": "Regional Cup", "DateStart": "2026-11-29", "League": "Asia Esports", "Region": "Asia", "TournamentLevel": "Secondary", "IsQualifier": 0},
        "LEC/2027": {"Name": "LEC 2027 Winter", "DateStart": "2027-01-15", "League": "LoL EMEA Championship", "Region": "EMEA", "TournamentLevel": "Primary", "IsQualifier": 0},
    }
    # Date-only Primary tournament fallback (unwritten event page -> u=None, lu='lol-emea-championship')
    got_tourn = hub.pick_next_pro(
        {}, lp_tourn, top_leagues, league_slug, {"LEC/2027": "lec-2027-winter"}, set(),
        team_slug, team_slugs_all, team_of, short_of, is_show_fn, "2026-11-25", "2026-11-25 23:00",
    )
    if not got_tourn or got_tourn.get("d") != "2027-01-15" or got_tourn.get("n") != "LEC 2027 Winter" or got_tourn.get("u") is not None or got_tourn.get("lu") != "lol-emea-championship":
        return f"unexpected date-only nextPro: {got_tourn}"

    # Scheduled Primary match overrides/specifies exact kickoff time & teams
    sched = {
        "m_sec": {"op": "Secondary/2026", "date": "2026-11-29 05:30", "a": "Team A", "b": "Team B", "w": "", "ff": 0, "n": 1},
        "m_lec": {"op": "LEC/2027", "date": "2027-01-15 17:00", "a": "G2 Esports", "b": "Fnatic", "w": "", "ff": 0, "n": 1},
    }
    got_match = hub.pick_next_pro(
        sched, lp_tourn, top_leagues, league_slug, {"LEC/2027": "lec-2027-winter"}, set(),
        team_slug, team_slugs_all, team_of, short_of, is_show_fn, "2026-11-25", "2026-11-25 23:00",
    )
    if not got_match or got_match.get("at") != "2027-01-15T17:00:00Z" or got_match.get("a") != "G2" or got_match.get("b") != "FNC" or got_match.get("au") != "g2-esports":
        return f"unexpected scheduled nextPro: {got_match}"
    return ""


def offseason_roster_check() -> str:
    """Verify lp_roster_changes + lp_players offseason signings, extensions, staff skip, and contract filtering."""
    import datetime
    import sqlite3

    today = datetime.date.today()
    t_leave = (today - datetime.timedelta(days=5)).isoformat()
    t_join = (today - datetime.timedelta(days=3)).isoformat()
    t_exp_future = (today + datetime.timedelta(days=365)).isoformat()
    t_exp_past = (today - datetime.timedelta(days=10)).isoformat()

    work = tempfile.mkdtemp(prefix="riftwise-offseason-test-")
    try:
        for name in ("fixture.db", "fixture_lp.db"):
            with gzip.open(os.path.join(HERE, name + ".gz"), "rb") as f, open(os.path.join(work, name), "wb") as g:
                shutil.copyfileobj(f, g)
        with gzip.open(os.path.join(HERE, "fixture_lists.json.gz"), "rt", encoding="utf-8") as f:
            lists = json.load(f)
        for key in ("team_renames", "team_shorts"):
            with open(os.path.join(work, key + ".json"), "w", encoding="utf-8") as f:
                json.dump(lists[key], f, ensure_ascii=False)

        db_path = os.path.join(work, "fixture.db")
        con = sqlite3.connect(db_path)
        con.execute("DROP TABLE IF EXISTS lp_roster_changes")
        con.execute(
            """CREATE TABLE lp_roster_changes (
                Date_Sort TEXT, Player TEXT, Direction TEXT, Team TEXT,
                RolesIngame TEXT, RolesStaff TEXT, Roles TEXT, Role TEXT,
                RoleModifier TEXT, Status TEXT, Preload TEXT, RosterChangeId TEXT
            )"""
        )
        # 1) Chovy leaves Gen.G and signs with Dplus Kia (0 games played there -> "Signed" transfer + starter)
        con.execute("UPDATE lp_players SET Team = 'Dplus Kia', Contract = ?, IsRetired = 0 WHERE OverviewPage = 'Chovy'", (t_exp_future,))
        # 2) Peyz bio still lags on Gen.G while RosterChanges has a newer Join to T1 (without a Leave row); Keria expired
        con.execute("UPDATE lp_players SET Team = 'Gen.G', Contract = ?, IsRetired = 0 WHERE OverviewPage = 'Peyz'", (t_exp_future,))
        con.execute("UPDATE lp_players SET Team = 'T1', Contract = ?, IsRetired = 0 WHERE OverviewPage = 'Keria'", (t_exp_past,))
        # 3) ShowMaker bio set to Coach on T1 with future contract (must NOT leak into starters, contracts, or expiring)
        con.execute("UPDATE lp_players SET Team = 'T1', Role = 'Coach', Contract = ?, IsRetired = 0 WHERE OverviewPage = 'ShowMaker'", (t_exp_future,))
        con.executemany(
            "INSERT INTO lp_roster_changes VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
            [
                (f"{t_leave} 00:00:00", "Chovy", "Leave", "Gen.G", "Mid", None, "Mid", "Mid", None, None, "leave", "rc_chovy_lv"),
                (f"{t_join} 00:00:00", "Chovy", "Join", "Dplus Kia", "Mid", None, "Mid", "Mid", None, None, "join", "rc_chovy_jn"),
                # Faker extension on same team/day with Preload=remain must NOT produce a transfer move
                (f"{t_leave} 00:00:00", "Faker", "Leave", "T1", "Mid", None, "Mid", "Mid", None, None, "remain", "rc_faker_ext1"),
                (f"{t_leave} 00:00:00", "Faker", "Join", "T1", "Mid", None, "Mid", "Mid", None, None, "remain", "rc_faker_ext2"),
                # Peyz canonical-first lookup check
                (f"{t_join} 00:00:00", "Peyz", "Join", "T1", "Bot", None, "Bot", "Bot", None, None, "join", "rc_peyz_jn"),
                # Staff-only join for ShowMaker (as Coach) must be ignored
                (f"{t_join} 00:00:00", "ShowMaker", "Join", "T1", None, "Head Coach", "Head Coach", "Coach", None, None, "join", "rc_coach_skip"),
            ],
        )
        con.commit()
        con.close()

        out = os.path.join(work, "out")
        build = subprocess.run(
            [sys.executable, "-u", os.path.join(STATS, "build_stats.py"), "--db", db_path,
             "--lp-db", os.path.join(work, "fixture_lp.db"), "--out", out,
             "--renames-cache", os.path.join(work, "team_renames.json"), "--offline"],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            env={**os.environ, "RIFTWISE_WEEK_TO": "2026-10-17"},
        )
        if build.returncode != 0:
            return f"offseason build exited {build.returncode}: {build.stderr[-2000:]}"
        with open(os.path.join(out, "latest.json"), encoding="utf-8") as f:
            v = json.load(f)["version"]
        hub_dir = os.path.join(out, v, "hub")

        with open(os.path.join(hub_dir, "moves.json"), encoding="utf-8") as f:
            mv = json.load(f)
        chovy_mv = [m for m in mv.get("list") or [] if m.get("u") == "chovy"]
        if not chovy_mv or chovy_mv[0]["to"]["n"] != "Dplus Kia" or chovy_mv[0]["to"]["g"] != 0 or chovy_mv[0]["from"]["n"] != "Gen.G":
            return f"missing expected Chovy 0-game signing in moves.json: {chovy_mv}"
        if any(m.get("u") == "faker" for m in mv.get("list") or []):
            return "Faker extension (Preload=remain) leaked into moves.json"
        if any(m.get("u") == "showmaker" for m in mv.get("list") or []):
            return "Staff-only move leaked into moves.json"
        if any(e.get("u") == "keria" for e in mv.get("expiring") or []):
            return "Expired past contract (Keria) leaked into moves.json expiring"
        if any(e.get("u") == "showmaker" for e in mv.get("expiring") or []):
            return "Staff/Coach bio (ShowMaker) leaked into moves.json expiring"

        with open(os.path.join(hub_dir, "team", "dplus-kia.json"), encoding="utf-8") as f:
            dk = json.load(f)
        dk_starters = {r: u for _, u, r in (dk.get("starters") or [])}
        if dk_starters.get("Mid") != "chovy":
            return f"expected chovy as Dplus Kia Mid starter, got {dk.get('starters')}"
        if (dk.get("contracts") or {}).get("chovy") != t_exp_future:
            return f"expected chovy future contract on Dplus Kia, got {dk.get('contracts')}"

        geng_slug = chovy_mv[0]["from"]["u"]
        with open(os.path.join(hub_dir, "team", f"{geng_slug}.json"), encoding="utf-8") as f:
            geng = json.load(f)
        if any(u == "chovy" for _, u, _ in (geng.get("starters") or [])) or "chovy" in (geng.get("contracts") or {}):
            return f"departed Chovy still shown on Gen.G: {geng.get('starters')}"

        with open(os.path.join(hub_dir, "team", "t1.json"), encoding="utf-8") as f:
            t1 = json.load(f)
        t1_starters = {r: u for _, u, r in (t1.get("starters") or [])}
        if t1_starters.get("Bot") != "peyz" or t1_starters.get("Mid") != "faker":
            return f"expected Peyz Bot + Faker Mid on T1 starters, got {t1.get('starters')}"
        if (t1.get("contracts") or {}).get("peyz") != t_exp_future or "keria" in (t1.get("contracts") or {}):
            return f"unexpected T1 contracts filtering: {t1.get('contracts')}"
        if "showmaker" in (t1.get("contracts") or {}) or any(u == "showmaker" for _, u, _ in (t1.get("starters") or [])):
            return f"Staff/Coach bio (ShowMaker) leaked into T1 starters/contracts: {t1.get('starters')} / {t1.get('contracts')}"

        with open(os.path.join(hub_dir, "player", "chovy.json"), encoding="utf-8") as f:
            ch = json.load(f)
        if ch.get("club") != "Dplus Kia" or ch.get("clubU") != "dplus-kia":
            return f"expected Chovy club updated to Dplus Kia, got {ch.get('club')}/{ch.get('clubU')}"

        audit = subprocess.run([sys.executable, "-u", os.path.join(STATS, "audit_data.py"), out],
                               capture_output=True, text=True, encoding="utf-8", errors="replace")
        if audit.returncode != 0:
            return f"offseason audit_data failed: {audit.stdout[-1500:]} {audit.stderr[-1500:]}"
        return ""
    finally:
        shutil.rmtree(work, ignore_errors=True)


def main() -> int:
    bad = rating_check()
    if bad:
        print(f"FAIL: player rating: {bad}")
        return 1
    bad = copies_check()
    if bad:
        print(f"FAIL: VOD copies: {bad}")
        return 1
    bad = data_fixes_check()
    if bad:
        print(f"FAIL: data fixes: {bad}")
        return 1
    bad = next_pro_check()
    if bad:
        print(f"FAIL: nextPro check: {bad}")
        return 1
    bad = offseason_roster_check()
    if bad:
        print(f"FAIL: offseason roster check: {bad}")
        return 1
    keep = "--keep" in sys.argv
    out_dir = sys.argv[sys.argv.index("--out") + 1] if "--out" in sys.argv else None
    work = tempfile.mkdtemp(prefix="riftwise-stats-test-")
    t0 = time.time()
    try:
        for name in ("fixture.db", "fixture_lp.db"):
            with gzip.open(os.path.join(HERE, name + ".gz"), "rb") as f, open(os.path.join(work, name), "wb") as g:
                shutil.copyfileobj(f, g)
        with gzip.open(os.path.join(HERE, "fixture_lists.json.gz"), "rt", encoding="utf-8") as f:
            lists = json.load(f)
        for key in ("team_renames", "team_shorts"):
            with open(os.path.join(work, key + ".json"), "w", encoding="utf-8") as f:
                json.dump(lists[key], f, ensure_ascii=False)
        out = os.path.abspath(out_dir) if out_dir else os.path.join(work, "out")
        build = subprocess.run(
            [sys.executable, "-u", os.path.join(STATS, "build_stats.py"), "--db", os.path.join(work, "fixture.db"),
             "--lp-db", os.path.join(work, "fixture_lp.db"), "--out", out,
             "--renames-cache", os.path.join(work, "team_renames.json"), "--offline"],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            env={**os.environ, "RIFTWISE_WEEK_TO": "2026-10-17"})  # the test games' last week (weekly.json)
        print(build.stdout[-3000:])
        if build.returncode != 0 or "\ndone: " not in "\n" + build.stdout:
            print(build.stderr[-6000:])
            print(f"FAIL: the build exited {build.returncode}")
            return 1
        with open(os.path.join(out, "latest.json"), encoding="utf-8") as f:
            v = json.load(f)["version"]
        missing = [p.format(v=v) for p in EXPECT if not os.path.exists(os.path.join(out, p.format(v=v)))]
        if missing:
            print("FAIL: the build didn't write " + ", ".join(missing))
            return 1
        with open(os.path.join(out, v, "hub", "weekly.json"), encoding="utf-8") as f:
            week = json.load(f)
        if not week["series"] or not week["results"]:
            print(f"FAIL: weekly.json has no series for {week['from']} to {week['to']}")
            return 1
        if not week.get("players") or not week.get("champs"):
            print("FAIL: weekly.json has no players of the week or champions")
            return 1
        with open(os.path.join(out, v, "hub", "rating.json"), encoding="utf-8") as f:
            rating = json.load(f)
        if not rating.get("base", {}).get("all|Mid") or not 0.3 < rating.get("scale", 0) < 5:
            print(f"FAIL: rating.json: scale {rating.get('scale')}, roles {sorted(rating.get('base', {}))[:6]}")
            return 1
        with open(os.path.join(out, v, "hub", "records.json"), encoding="utf-8") as f:
            rec = json.load(f)
        with open(os.path.join(out, v, "hub", "moves.json"), encoding="utf-8") as f:
            mv = json.load(f)
        if not isinstance(mv.get("list"), list) or not isinstance(mv.get("expiring"), list):
            print(f"FAIL: moves.json invalid keys: {list(mv.keys())}")
            return 1
        with open(os.path.join(out, v, "hub", "home.json"), encoding="utf-8") as f:
            hm = json.load(f)
        if not isinstance(hm.get("moves"), list) or not isinstance(hm.get("expiring"), list):
            print(f"FAIL: home.json invalid keys: {list(hm.keys())}")
            return 1
        if not isinstance(rec.get("intl"), dict):
            print("FAIL: records.json missing 'intl' scope dict")
            return 1
        if "dpm" in rec.get("player", {}) and (not rec["player"]["dpm"] or rec["player"]["dpm"][0].get("v", 0) <= 0):
            print(f"FAIL: records.json invalid player/dpm: {rec['player']['dpm'][:1]}")
            return 1
        with open(os.path.join(out, v, "hub", "event", "worlds-2024-main-event.json"), encoding="utf-8") as f:
            w24 = json.load(f)
        pls = w24.get("players") or []
        if not pls or not any(p.get("tdth", 0) >= p.get("d", 0) and p.get("tdth", 0) > 0 for p in pls):
            print("FAIL: worlds-2024-main-event players missing valid tdth totals")
            return 1
        for p in pls:
            if p.get("ctrg") is not None and not (0 <= p.get("ctr", 0) <= p["ctrg"]):
                print(f"FAIL: invalid CTR counts on player {p.get('n')}: ctr={p.get('ctr')} ctrg={p.get('ctrg')}")
                return 1
            if p.get("tn10", 0) > 0 and p.get("g10") is None:
                print(f"FAIL: tn10>0 without g10 on player {p.get('n')}")
                return 1
        game_dir = os.path.join(out, v, "hub", "game")
        if not os.path.isdir(game_dir):
            print("FAIL: missing hub/game directory")
            return 1
        pk_seen = c10_seen = c20_seen = 0
        for fn in sorted(os.listdir(game_dir)):
            if not fn.endswith(".json"):
                continue
            with open(os.path.join(game_dir, fn), encoding="utf-8") as mf:
                mdata = json.load(mf)
            for gm in mdata.get("games") or []:
                if "fp" in gm and gm["fp"] != "r":
                    print(f"FAIL: unexpected fp={gm['fp']} in {fn}")
                    return 1
                for gp in gm.get("p") or []:
                    if "pk" in gp:
                        if not (1 <= gp["pk"] <= 10):
                            print(f"FAIL: out-of-range pick order pk={gp['pk']} in {fn}")
                            return 1
                        pk_seen += 1
                    if "c10" in gp:
                        c10_seen += 1
                    if "c20" in gp:
                        c20_seen += 1
        if pk_seen == 0 or c10_seen == 0 or c20_seen == 0:
            print(f"FAIL: expected pk/c10/c20 in hub/game/*.json, saw pk={pk_seen}, c10={c10_seen}, c20={c20_seen}")
            return 1
        audit = subprocess.run([sys.executable, "-u", os.path.join(STATS, "audit_data.py"), out],
                               capture_output=True, text=True, encoding="utf-8", errors="replace")
        print(audit.stdout[-2500:])
        if audit.returncode != 0:
            print(audit.stderr[-3000:])
            print("FAIL: the data check found broken files")
            return 1
        # Verify shrinkage guard refuses unexpected >2% drops unless --allow-shrink is passed
        shrink_out = os.path.join(work, "shrink_out")
        os.makedirs(os.path.join(shrink_out, "20200101000000"), exist_ok=True)
        with open(os.path.join(shrink_out, "20200101000000", "meta.json"), "w", encoding="utf-8") as f:
            json.dump({"games": 50000, "series": 20000, "teams": 1000, "players": 5000}, f)
        with open(os.path.join(shrink_out, "latest.json"), "w", encoding="utf-8") as f:
            json.dump({"version": "20200101000000"}, f)
        base_cmd = [
            sys.executable, "-u", os.path.join(STATS, "build_stats.py"),
            "--db", os.path.join(work, "fixture.db"),
            "--lp-db", os.path.join(work, "fixture_lp.db"),
            "--out", shrink_out,
            "--renames-cache", os.path.join(work, "team_renames.json"),
            "--offline",
        ]
        refused = subprocess.run(base_cmd, capture_output=True, text=True, encoding="utf-8", errors="replace",
                                 env={**os.environ, "RIFTWISE_WEEK_TO": "2026-10-17"})
        if refused.returncode == 0 or "refusing to publish" not in (refused.stderr + refused.stdout):
            print(f"FAIL: expected shrinkage guard to fail, got rc={refused.returncode}")
            return 1
        with open(os.path.join(shrink_out, "latest.json"), encoding="utf-8") as f:
            if json.load(f).get("version") != "20200101000000":
                print("FAIL: shrinkage guard still overwrote latest.json")
                return 1
        allowed = subprocess.run(base_cmd + ["--allow-shrink"], capture_output=True, text=True, encoding="utf-8", errors="replace",
                                 env={**os.environ, "RIFTWISE_WEEK_TO": "2026-10-17"})
        if allowed.returncode != 0:
            print(allowed.stderr[-3000:])
            print(f"FAIL: --allow-shrink failed with exit {allowed.returncode}")
            return 1
        with open(os.path.join(shrink_out, "latest.json"), encoding="utf-8") as f:
            if json.load(f).get("version") == "20200101000000":
                print("FAIL: --allow-shrink did not update latest.json")
                return 1
        print(f"ok: test build {v} checked in {time.time() - t0:.0f}s")
        return 0
    finally:
        if keep:
            print(f"output kept in {work}")
        else:
            shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
