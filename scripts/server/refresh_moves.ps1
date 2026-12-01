# Generates C:\inetpub\wwwroot\riftwise\stats\moves-live.json in ~3s from the active stats build
# and pro_games_catalog.db (lp_roster_changes), so Stove League signings appear live without waiting
# for a multi-hour full stats build.
$ErrorActionPreference = 'Stop'
$py = 'C:\Users\TV\AppData\Local\Programs\Python\Python313\python.exe'
$tmp = Join-Path $env:TEMP ("rw_refresh_moves_{0}.py" -f $PID)

$code = @'
import datetime
import json
import os
import re
import sqlite3
import sys
from collections import defaultdict

STATS_ROOT = r"C:\inetpub\wwwroot\riftwise\stats"
SCRIPTS_DIR = r"C:\Scripts\riftwise"
CAT_DB = r"C:\Users\TV\twitch_bot\data\pro_games_catalog.db"

sys.path.insert(0, SCRIPTS_DIR)
import hub_util
import player_rating as prating
from names import canon_team, show_team

with open(os.path.join(STATS_ROOT, "latest.json"), encoding="utf-8") as f:
    ver = json.load(f)["version"]
hub_dir = os.path.join(STATS_ROOT, ver, "hub")

with open(os.path.join(hub_dir, "moves.json"), encoding="utf-8") as f:
    base_moves = json.load(f)
with open(os.path.join(hub_dir, "leagues.json"), encoding="utf-8") as f:
    leagues = json.load(f)
with open(os.path.join(hub_dir, "alias.json"), encoding="utf-8") as f:
    aliases = json.load(f)
with open(os.path.join(hub_dir, "search", "teams.json"), encoding="utf-8") as f:
    s_teams = json.load(f)
with open(os.path.join(hub_dir, "search", "players.json"), encoding="utf-8") as f:
    s_players = json.load(f)
with open(os.path.join(hub_dir, "rating.json"), encoding="utf-8") as f:
    rf = json.load(f)

league_slug_by_name = {l["l"]: l["u"] for l in leagues if l.get("l") and l.get("u")}
for l in leagues:
    if l.get("s") and l.get("u"):
        league_slug_by_name.setdefault(l["s"], l["u"])
INTL_LUS = {
    "world-championship", "mid-season-invitational", "first-stand",
    "esports-world-cup", "esports-nations-cup", "asian-games-2018",
    "road-to-asian-games-2022",
}

team_alias = aliases.get("team", {})
written_teams = {}
team_name_to_slug = {}
for row in s_teams:
    tn = row[0]
    tu = row[1] or hub_util.pretty(tn)
    written_teams[tu] = tn
    team_name_to_slug[tn.lower()] = tu
    team_name_to_slug[hub_util.pretty(tn)] = tu
    for old_n in (row[4] or "").split(" | "):
        if old_n.strip():
            team_name_to_slug.setdefault(old_n.strip().lower(), tu)
            team_name_to_slug.setdefault(hub_util.pretty(old_n.strip()), tu)


def resolve_team(raw_t, dt=""):
    if not raw_t or "national team" in raw_t.lower():
        return None, None
    for cand in (canon_team(raw_t, dt or None, None), canon_team(raw_t), show_team(raw_t), raw_t):
        if not cand:
            continue
        p = hub_util.pretty(cand)
        tu = team_name_to_slug.get(cand.lower()) or team_name_to_slug.get(p) or team_alias.get(p)
        if tu and tu in written_teams:
            return written_teams[tu], tu
    return None, None


player_slugs = set()
player_by_key = defaultdict(list)
for row in s_players:
    pn = row[0]
    pu = row[1] or hub_util.pretty(pn)
    player_slugs.add(pu)
    if pu not in player_by_key[pn.lower()]:
        player_by_key[pn.lower()].append(pu)
    if pu not in player_by_key[pu]:
        player_by_key[pu].append(pu)

player_json_cache = {}


def get_player_json(pu):
    if pu not in player_json_cache:
        pp = os.path.join(hub_dir, "player", f"{pu}.json")
        if os.path.exists(pp):
            with open(pp, encoding="utf-8") as f:
                player_json_cache[pu] = json.load(f)
        else:
            player_json_cache[pu] = None
    return player_json_cache[pu]


resolved_player_cache = {}


def resolve_player_slug(raw_p):
    if not raw_p:
        return None
    rp = raw_p.strip()
    if rp in resolved_player_cache:
        return resolved_player_cache[rp]
    ans = None
    p_full = hub_util.pretty(rp)
    if p_full in player_slugs:
        ans = p_full
    else:
        cands = player_by_key.get(rp.lower(), [])
        if len(cands) == 1:
            ans = cands[0]
        else:
            m_par = re.match(r"^(.*?)\s*\(([^)]*)\)\s*$", rp)
            base_n = m_par.group(1).strip() if m_par else rp
            cands_b = player_by_key.get(base_n.lower(), [])
            if len(cands_b) == 1:
                ans = cands_b[0]
            elif len(cands_b) > 1:
                for cand_u in cands_b:
                    pj = get_player_json(cand_u)
                    if pj and (pj.get("page") or "").lower() == rp.lower():
                        ans = cand_u
                        break
    resolved_player_cache[rp] = ans
    return ans


ROLE_ALIASES = {
    "top": "Top", "top laner": "Top", "toplaner": "Top",
    "jng": "Jungle", "jun": "Jungle", "jungle": "Jungle", "jungler": "Jungle",
    "mid": "Mid", "middle": "Mid", "mid laner": "Mid", "midlaner": "Mid",
    "bot": "Bot", "adc": "Bot", "ad carry": "Bot", "bot laner": "Bot", "botlaner": "Bot",
    "sup": "Support", "supp": "Support", "support": "Support",
}


def norm_role(*vals):
    for v in vals:
        if not v:
            continue
        for tok in re.split(r"[,;/|]+", str(v)):
            m = ROLE_ALIASES.get(tok.strip().lower())
            if m:
                return m
    return None


today = datetime.date.today().isoformat()
moves_cut = base_moves.get("since") or (datetime.date.today() - datetime.timedelta(days=150)).isoformat()
recent_cut_yr = str(int(today[:4]) - 1)

db_uri = "file:" + CAT_DB.replace("\\", "/") + "?mode=ro"
con = sqlite3.connect(db_uri, uri=True, timeout=15.0)
con.row_factory = sqlite3.Row
cur = con.cursor()
cur.execute("""
SELECT Date_Sort, Player, Direction, Team, RolesIngame, RolesStaff, Roles, Role, RoleModifier, Status, Preload
FROM lp_roster_changes
ORDER BY Date_Sort ASC, RosterChangeId ASC
""")
rc_rows = cur.fetchall()
con.close()

last_leave = {}
joins_by_p = defaultdict(list)

for rc in rc_rows:
    dt = (rc["Date_Sort"] or "")[:10]
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", dt):
        continue
    direction = (rc["Direction"] or "").strip().lower()
    if direction not in ("join", "leave"):
        continue
    if rc["RolesStaff"] and not rc["RolesIngame"] and norm_role(rc["Role"]) is None:
        continue
    tn, tu = resolve_team(rc["Team"], dt)
    if not tu:
        continue
    pu = resolve_player_slug(rc["Player"])
    if not pu:
        continue
    preload = (rc["Preload"] or "").strip().lower()
    is_ren = preload in {"remain", "extended", "extend", "renew"} or preload.startswith(("remain", "extend"))
    role = norm_role(rc["RolesIngame"], rc["Roles"], rc["Role"])
    if direction == "leave":
        if not is_ren:
            last_leave[pu] = (dt, tn, tu)
    else:
        prev_lv = last_leave.get(pu)
        if prev_lv and prev_lv[2] == tu and prev_lv[0] == dt:
            is_ren = True
        if not is_ren and dt >= moves_cut:
            joins_by_p[pu].append((dt, tn, tu, role, prev_lv))

team_lu_cache = {}


def get_team_lu(tu):
    if tu in team_lu_cache:
        return team_lu_cache[tu]
    tp = os.path.join(hub_dir, "team", f"{tu}.json")
    lu = None
    if os.path.exists(tp):
        with open(tp, encoding="utf-8") as f:
            td = json.load(f)
        lg_name = (td.get("rating") or {}).get("league")
        lu = league_slug_by_name.get(lg_name) if lg_name else None
        if not lu:
            evs = td.get("events") or []
            lu = (
                next((e.get("lu") for e in evs if e.get("lu") and e.get("lu") not in INTL_LUS), None)
                or next((e.get("lu") for e in evs if e.get("lu")), None)
            )
    team_lu_cache[tu] = lu
    return lu


def get_player_rt(pu):
    for sub in ("playergames2y", "playergames"):
        gp = os.path.join(hub_dir, sub, f"{pu}.json")
        if os.path.exists(gp):
            with open(gp, encoding="utf-8") as f:
                grows = json.load(f)
            vals = [
                v for r in grows
                if r[0][:4] >= recent_cut_yr
                for v in (prating.rate(r, rf["base"], rf["scale"]),)
                if v is not None
            ]
            return round(sum(vals) / len(vals), 1) if len(vals) >= 5 else None
    return None


merged_by_key = {(m["u"], m["to"]["u"]): dict(m) for m in base_moves.get("list", [])}

for pu, jlist in joins_by_p.items():
    pd = get_player_json(pu)
    if not pd or (pd.get("g") or 0) < 15:
        continue
    clubs = sorted(
        (t for t in (pd.get("teams") or []) if t.get("u") and "national team" not in (t.get("n") or "").lower()),
        key=lambda t: t.get("from") or "",
        reverse=True,
    )
    rt_val = None
    rt_loaded = False
    for dt_j, tn_j, tu_j, role_j, prev_lv in jlist:
        from_rec = None
        if prev_lv and prev_lv[2] != tu_j:
            from_rec = {"n": prev_lv[1], "u": prev_lv[2], "to": prev_lv[0]}
        else:
            cutoff_from = (datetime.date.fromisoformat(dt_j) - datetime.timedelta(days=1100)).isoformat()
            prev_p = next((t for t in clubs if t["u"] != tu_j and (t.get("to") or "") >= cutoff_from), None)
            if prev_p:
                from_rec = {"n": prev_p["n"], "u": prev_p["u"], "to": (prev_p.get("to") or "")[:10]}
        if not from_rec or from_rec["u"] == tu_j:
            continue
        existing = merged_by_key.get((pu, tu_j))
        if existing:
            gap_d = abs((datetime.date.fromisoformat(existing["d"]) - datetime.date.fromisoformat(dt_j)).days)
            if gap_d <= 45:
                existing["d"] = dt_j
        else:
            if not rt_loaded:
                rt_val = get_player_rt(pu)
                rt_loaded = True
            evs = pd.get("events") or []
            lu = (
                next((e.get("lu") for e in evs if e.get("tu") == tu_j and e.get("lu") and e.get("lu") not in INTL_LUS), None)
                or get_team_lu(tu_j)
            )
            mv = {
                "d": dt_j, "n": pd["name"], "u": pu, "r": role_j or pd.get("role") or "",
                "from": from_rec, "to": {"n": tn_j, "u": tu_j, "g": 0}, "g": pd["g"], "lu": lu,
            }
            if rt_val is not None:
                mv["rt"] = rt_val
            merged_by_key[(pu, tu_j)] = mv

final_list = sorted(merged_by_key.values(), key=lambda m: (m["d"], m["g"]), reverse=True)[:1000]
out_doc = {"since": moves_cut, "list": final_list, "expiring": base_moves.get("expiring", [])}
out_path = os.path.join(STATS_ROOT, "moves-live.json")
tmp_path = out_path + ".tmp"
with open(tmp_path, "w", encoding="utf-8", newline="\n") as f:
    json.dump(out_doc, f, ensure_ascii=False, separators=(",", ":"))
os.replace(tmp_path, out_path)
'@

try {
    [IO.File]::WriteAllText($tmp, $code, (New-Object Text.UTF8Encoding $false))
    & $py -X utf8 $tmp
    if ($LASTEXITCODE -ne 0) { throw "refresh_moves python exited $LASTEXITCODE" }
} finally {
    Remove-Item $tmp -Force -ErrorAction SilentlyContinue
}
