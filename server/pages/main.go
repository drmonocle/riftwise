// riftwise-pages gives every RiftWise stats page (riftwise.gg/player/faker,
// /team/t1, /tournament/worlds-2025, /match/..., /champion/ahri, /league/lck, /stats...) the app's index.html
// with that page's own title, description, canonical address, link-preview tags, JSON-LD and a plain-HTML
// summary in <noscript> (for crawlers that don't run scripts), so search engines index each page and links
// shared in chat apps show what they point to. It also serves the sitemaps. IIS sends only those addresses
// here; everything else stays plain IIS. (The JSON-LD / noscript / Twitter tags came from Antigravity's SEO pass
// on the server, 2026-10-17.)
//
// Titles and descriptions come from the nightly stats build (stats/<version>/hub/seo/*.tsv), and the
// page itself is the deployed index.html; both are re-read when they change.
//
// IIS forwards the pages as /riftwise/<page> (basePath, the address they had before the move to riftwise.gg);
// every address this service writes (canonical, sitemaps, redirects) is the public one under -public.
//
//	riftwise-pages -site C:\inetpub\riftwise.gg -stats C:\inetpub\wwwroot\riftwise\stats -addr 127.0.0.1:8093
package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"html"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const (
	version  = "1.6.58" // the app's version (package.json; npm run set-version), reported by the health check
	basePath = "/riftwise/" // what IIS forwards here
	perMap   = 45000        // URLs per sitemap file (the limit is 50,000)
)

var started = time.Now() // reported by the health check: a fresh time means a new exe really took over

// publicURL is the site's public address with a trailing slash (-public); publicPath its path part ("/").
var publicURL, publicPath = "https://riftwise.gg/", "/"

func setPublic(u string) {
	publicURL = strings.TrimRight(u, "/") + "/"
	publicPath = "/"
	if i := strings.Index(publicURL, "://"); i >= 0 {
		if j := strings.Index(publicURL[i+3:], "/"); j >= 0 {
			publicPath = publicURL[i+3+j:]
		}
	}
}

// Path segment -> seo file kind
var kinds = map[string]string{"team": "team", "player": "player", "tournament": "event", "match": "game", "champion": "champ", "league": "league"}
var kindPath = map[string]string{"team": "team", "player": "player", "event": "tournament", "game": "match", "champ": "champion", "league": "league"}
var legacyEntityPath = map[string]string{"event": "tournament", "champ": "champion", "game": "match"}

var teamSlugAliases = map[string]string{
	"geng-esports":           "geng",
	"lyon-gaming":            "lyon",
	"movistar-koi-2018-2024": "movistar-koi-2017-2024",
	"bds":                    "shifters",
	"team-bds":               "shifters",
	"drx":                    "kiwoom-drx",
	"kz":                     "kiwoom-drx",
	"kingzone":               "kiwoom-drx",
	"kingzone-dragonx":       "kiwoom-drx",
	"lz":                     "kiwoom-drx",
	"longzhu":                "kiwoom-drx",
	"longzhu-gaming":         "kiwoom-drx",
	"lr":                     "los-ratones",
	"ratones":                "los-ratones",
}

var leagueSlugAliases = map[string]string{
	"eulcs": "europe-league-championship-series",
	"nalcs": "north-america-league-championship-series",
}

var playerSlugAliases = map[string]string{
	"thebausffs":         "baus",
	"the-bausffs":        "baus",
	"bausffs":            "baus",
	"thebaus":            "baus",
	"the-baus":           "baus",
	"rekky":              "rekkles",
	"reven-antonio-pino": "reven",
}

var earlyWorldsAliases = map[string]string{
	"worlds-2011":  "worlds-season-1",
	"worlds-2012":  "worlds-season-2",
	"worlds-2013":  "worlds-season-3",
	"lck-cup-2024": "lck-cup-2025",
}

var reHexSuffix = regexp.MustCompile(`^(.*)-[0-9a-f]{5}$`)

func resolveAliasSlug(kind, slug string) string {
	switch kind {
	case "team":
		return teamSlugAliases[slug]
	case "league":
		return leagueSlugAliases[slug]
	case "player":
		return playerSlugAliases[slug]
	case "event":
		s := slug
		for _, p := range [][2]string{
			{"lol-world-championship-", "worlds-"},
			{"world-championship-", "worlds-"},
			{"lol-mid-season-invitational-", "msi-"},
			{"mid-season-invitational-", "msi-"},
			{"first-stand-tournament-", "first-stand-"},
		} {
			if rest, ok := strings.CutPrefix(s, p[0]); ok && len(rest) >= 4 && isYear(rest[:4]) {
				s = p[1] + rest
				break
			}
		}
		if w, ok := earlyWorldsAliases[s]; ok {
			s = w
		}
		if s != slug {
			return s
		}
	}
	return ""
}

// resolveSlugFallback strips legacy 5-char disambiguation hashes (dplus-kia-772a4 -> dplus-kia) and repeated year
// suffixes (hong-kong-attitude-2013-2013 -> hong-kong-attitude) when the base slug exists in the loaded build.
func (s *store) resolveSlugFallback(kind, slug string) string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	check := func(cand string) string {
		if cand == "" || cand == slug {
			return ""
		}
		if _, ok := s.pages[kind][cand]; ok {
			return cand
		}
		if a := s.alias[kind][cand]; a != "" {
			return a
		}
		return ""
	}
	if m := reHexSuffix.FindStringSubmatch(slug); m != nil {
		if got := check(m[1]); got != "" {
			return got
		}
	}
	if len(slug) > 10 && slug[len(slug)-5] == '-' && slug[len(slug)-10] == '-' && isYear(slug[len(slug)-4:]) && slug[len(slug)-4:] == slug[len(slug)-9:len(slug)-5] {
		if got := check(slug[:len(slug)-5]); got != "" {
			return got
		}
		if got := check(slug[:len(slug)-10]); got != "" {
			return got
		}
	}
	return ""
}

// resolveMatchRedirect resolves guessed / search-engine match URLs:
//   - /match/worlds-2024-main-event-finals-5 -> /match/worlds-2024-main-event-finals-1?g=5
//   - /match/msi-2024-finals-5               -> /match/msi-2024-main-event-finals-1?g=5
//   - /match/bilibili-gaming-vs-t1-worlds-2026-semifinals-2 -> match slug if played, else /tournament/worlds-2026
func (s *store) resolveMatchRedirect(slug string) (targetPath, query string) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	games := s.pages["game"]
	events := s.pages["event"]
	matchCand := func(c string) string {
		if _, ok := games[c]; ok {
			return c
		}
		if !strings.Contains(c, "-main-event-") {
			for _, st := range []string{"-finals-", "-semifinals-", "-quarterfinals-", "-bracket-stage-", "-knockout-stage-", "-playoffs-"} {
				if i := strings.Index(c, st); i > 0 {
					withMain := c[:i] + "-main-event" + c[i:]
					if _, ok := games[withMain]; ok {
						return withMain
					}
				}
			}
		}
		return ""
	}
	if m := matchCand(slug); m != "" && m != slug {
		return "match/" + m, ""
	}
	if len(slug) > 2 && slug[len(slug)-2] == '-' && slug[len(slug)-1] >= '2' && slug[len(slug)-1] <= '5' {
		if m := matchCand(slug[:len(slug)-2] + "-1"); m != "" {
			return "match/" + m, "g=" + slug[len(slug)-1:]
		}
	}
	if i := strings.Index(slug, "-vs-"); i > 0 {
		tail := slug[i+4:]
		norm := tail
		for _, pair := range [][2]string{
			{"-semifinal", "-semifinals-1"},
			{"-quarterfinal", "-quarterfinals-1"},
			{"-final", "-finals-1"},
			{"-semifinals", "-semifinals-1"},
			{"-quarterfinals", "-quarterfinals-1"},
			{"-finals", "-finals-1"},
		} {
			if strings.HasSuffix(norm, pair[0]) {
				norm = strings.TrimSuffix(norm, pair[0]) + pair[1]
				break
			}
		}
		for _, src := range []string{tail, norm} {
			for p := 0; p < len(src); p++ {
				if p > 0 && src[p-1] != '-' {
					continue
				}
				sub := src[p:]
				if m := matchCand(sub); m != "" {
					return "match/" + m, ""
				}
				if len(sub) > 2 && sub[len(sub)-2] == '-' && sub[len(sub)-1] >= '2' && sub[len(sub)-1] <= '5' {
					if m := matchCand(sub[:len(sub)-2] + "-1"); m != "" {
						return "match/" + m, "g=" + sub[len(sub)-1:]
					}
				}
			}
		}
		// Match not played yet: fall back to the tournament page if a known event slug appears after -vs-.
		parts := strings.Split(tail, "-")
		for start := 0; start < len(parts); start++ {
			for end := len(parts); end > start+1; end-- {
				candEv := strings.Join(parts[start:end], "-")
				if _, ok := events[candEv]; ok {
					return "tournament/" + candEv, ""
				}
			}
		}
	}
	return "", ""
}

// Every build has these; league.tsv only exists in builds from 2026-10 on, so it's optional.
var requiredKinds = []string{"team", "player", "event", "game", "champ"}
var sections = map[string][2]string{
	"":            {"Pro Stats: every League of Legends esports game since 2011", "Search every pro League of Legends team, player, tournament and champion since 2011: results, brackets, drafts, builds, records and power rankings, updated through the day."},
	"tournaments": {"Pro LoL tournaments by year", "Every professional League of Legends tournament since 2011, by year: results, brackets, standings and stats."},
	"leagues":     {"Every pro LoL league and its champions", "Every professional League of Legends league since 2011: each season's winner, the most successful teams and every tournament."},
	"patches":     {"The pro LoL meta on every patch", "The most picked and banned champions on every League of Legends patch in professional play, since 2011."},
	"champions":   {"Champion pick, ban and win rates in pro play", "Pick, ban and win rates for every champion in professional League of Legends, by patch and by year."},
	"records":     {"All-time pro LoL records", "Fastest wins, longest games, most kills and other all-time records from professional League of Legends."},
	"titles":      {"Every pro LoL title winner", "Every Worlds, MSI, First Stand and league title winner in professional League of Legends history."},
	"compare":     {"Compare pro LoL teams and players", "Compare any two professional League of Legends teams or players side by side."},
	"data":        {"Free pro LoL data downloads (CSV)", "Every professional League of Legends game since 2011 as a free CSV spreadsheet: players, champions, drafts, gold, damage and objectives."},
	"prep":        {"LoL match prep for analysts and casters", "Prep any pro League of Legends match: storylines, form, head-to-head, team numbers, draft tendencies and every lane, free."},
	"rankings":    {"LoL power rankings: every pro team, every region", "Power rankings for every active professional League of Legends team on one scale across all regions, with win chances, league strength and how accurate they have been."},
	"finder":      {"Pro LoL game finder", "Find any professional League of Legends game: filter by league, year, patch, team, champion, side and result, then download the list."},
	"draft":       {"Pro LoL draft board", "Plan a League of Legends draft between two pro teams with their champion pools, first picks, bans and win rates in view."},
	"leaders":     {"Pro LoL player leaderboards: every stat, every league", "Rank every player of a League of Legends league season or tournament on any stat: KDA, damage, gold, CS, vision, laning leads at 15 minutes and more, by role, with a minimum number of games."},
	"tiers":       {"Pro LoL tier list by role and patch", "What pro League of Legends teams actually pick and ban on each patch, by role: every champion placed in a tier by its presence and win rate in pro games."},
	"items":       {"Has a pro ever built it? LoL pro item history", "Look up whether a pro League of Legends player has ever finished a game with an item, every game they did, and which pros built an item most, from the final inventory of every pro game since 2011."},
	"counters":    {"LoL counter-pick finder: every pro lane matchup", "Pick a champion and see every lane opponent pro play has put against it, with its win rate and gold lead at 15 minutes in that matchup, from every pro game since 2011."},
	"synergy":     {"LoL champion duo synergies: 2v2 and role-pair win rates", "Find the best professional League of Legends 2v2 and role-pair champion synergies across Mid + Jungle, Bot + Support, Top + Jungle and every league, with synergy win-rate lift and 15-minute gold leads."},
	"weekly":      {"The week in pro LoL: upsets, records, best games", "The last seven days of professional League of Legends in one page: the biggest upsets, who moved in the power rankings, all-time records set, the best games and every result."},
	"best":        {"The best pro LoL games ever, rated", "Every professional League of Legends game since 2011 rated 0 to 100 for action, closeness, stakes and drama: the best games and series of all time, by year and by league."},
	"worlds":      {"LoL Worlds hub: facts, Swiss stage and bracket picker", "The League of Legends World Championship on one page: the standout stats from every game so far, a Swiss stage and knockout picker with each team's win chances, and the chances of every team to win Worlds."},
	"msi":         {"LoL MSI hub: every Mid-Season Invitational in numbers", "The League of Legends Mid-Season Invitational on one page: the standout stats from every game, for one year or every MSI together."},
	"first-stand": {"LoL First Stand hub: facts from every game", "League of Legends First Stand on one page: the standout stats from every game, for one year or every First Stand together."},
	"about":       {"How RiftWise counts pro LoL stats", "Where RiftWise's pro League of Legends numbers come from and what every stat means: KDA, KP, DMG%, GD per minute, presence, blind picks, the player rating and more."},
	"teams":       {"Every pro LoL team since 2011", "Every professional League of Legends team since 2011 in one list: filter by region and by the last year played, sorted by games."},
	"players":     {"Every pro LoL player since 2011", "Every professional League of Legends player since 2011 in one list: filter by role and by the last year played, sorted by games."},
	"moves":       {"Pro LoL roster moves and expiring contracts", "Recent pro League of Legends team transfers and expiring player contracts across every region, sorted by date and player rating."},
	"gm":          {"Pro LoL roster builder and lineup simulator", "Build any five-player pro League of Legends lineup: combined rating, gold and damage share fit, Fearless flex depth and teammate chemistry."},
	"pickem":      {"Pro LoL Pick'Em and friends leagues", "Predict upcoming professional League of Legends matches across LCK, LPL, LEC, LCS and international events, and compete on private friends league leaderboards."},
	"changelog":   {"What's new on RiftWise", "Recent analyst tools, broadcast overlays, pro stats features and roadmap updates on RiftWise."},
}

// entityTabs: the other tabs of a team's, player's and tournament's page (/team/t1/matches), the app's ENTITY_TABS
// (src/hub/route.ts): the tab's English title and description, {name} being the team's, player's or tournament's.
// They are served like the page itself (indexed when it is), with their own title and the page's preview picture.
var entityTabs = map[string]map[string][2]string{
	"team": {
		"stats":     {"{name} stats: early game, playstyle and draft", "{name}'s numbers for any period: early-game leads, objectives, playstyle, draft tendencies and league ranks."},
		"matches":   {"{name} matches: every series and head-to-head", "Every pro series {name} has played, and its record against every opponent."},
		"history":   {"{name} history: tournaments, placements and rosters", "Every tournament {name} has played with its placement and prize, and its roster every year."},
		"champions": {"{name} champions: most picked and banned", "The champions {name} picks most, bans most and sees banned against it, over every pro game."},
	},
	"player": {
		"stats":     {"{name} stats by season: KDA, CS, damage and laning", "{name}'s numbers for any period: KDA, CS, damage, gold and vision shares, laning leads at 15 minutes and league ranks."},
		"champions": {"{name} champion pool: every champion played", "Every champion {name} has played in pro games, with games, win rate and KDA."},
		"matches":   {"{name} match history: every pro game", "Every pro game {name} has played, with the champion, KDA and result."},
		"career":    {"{name} career: teams, tournaments and titles", "{name}'s career: every team, every tournament with its placement, and every year."},
	},
	"tournament": {
		"matches":   {"{name}: every series and result", "Every series of {name}, stage by stage."},
		"stats":     {"{name} stats: players, teams and records", "{name} in numbers: player and team stats, leaders and the standout stats from every game."},
		"champions": {"{name} champions: picks, bans and win rates", "Every champion picked or banned at {name}, with its presence and win rate."},
		"teams":      {"{name} teams and rosters", "Every team at {name}, with its record and roster."},
	},
}

// entityTab: the tab an address asks for (/team/t1/matches -> its texts), ok false when it isn't one.
func entityTab(parts []string) ([2]string, bool) {
	if len(parts) != 3 {
		return [2]string{}, false
	}
	t, ok := entityTabs[parts[0]][strings.ToLower(parts[2])]
	return t, ok
}

type entry struct {
	title, desc string
	index       bool
	summary     string // a few sentences with numbers for the page itself (bigger pages; the build's 5th column)
	games       int    // pro game count extracted from desc for crawl/IndexNow prioritization
}

// intlPage: what the stats build wrote for one Worlds / MSI / First Stand page (seo_pages.py): its title and
// description, a plain-HTML summary (winner, final, standings, leaders, every series) and schema.org data.
type intlPage struct {
	Title string            `json:"title"`
	Desc  string            `json:"desc"`
	HTML  string            `json:"html"`
	LD    []json.RawMessage `json:"ld"`
}

type store struct {
	mu          sync.RWMutex
	site        string // the web build (index.html)
	stats       string // the stats data (latest.json, <version>/hub/...)
	version     string
	pages       map[string]map[string]entry  // kind -> slug -> entry
	order       map[string][]string          // kind -> slugs in file order (for sitemaps)
	alias       map[string]map[string]string // kind -> old slug or short name -> current (team: "sk-telecom-t1", league: "lck")
	intl        map[string]intlPage          // "worlds", "worlds/2025", "msi/all"... -> the page's summary (hub/seo/pages)
	ratings     *ratingsFile                 // hub/ratings.json: the power ratings behind /og/today.png (og_today.go)
	logos       map[string]bool              // hub/logos.json: slugs with /stats/logos/<slug>.webp
	photos      map[string]bool              // hub/photos.json: slugs with /stats/photos/<slug>.webp
	champByName map[string]string            // lower-case champion display name -> slug
	ssrMu       sync.Mutex
	ssrCache    map[string]ssrResult
	ssrVer      string
	movesVer    string
	movesStamp  int64
	movesCache  *ssrMovesDoc
	failed      string // a build without hub files (logged once, not retried)
	indexHTML   string
	indexMod    time.Time
	checked     time.Time
}

// IndexNow: after a new stats build, the pages that are new or changed are reported to the search engines that take
// it (Bing, Yandex, Naver, Seznam; DuckDuckGo, Yahoo and Ecosia show Bing's index) instead of waiting for their
// crawlers. The key is public by design: the site serves it as <publicURL><indexNowKey>.txt (web/ in the app).
const indexNowKey = "8857f591ec7075047cd40b758014ae0c"

// indexNowOn: set by main (-indexnow); off in tests, so they never call out.
var indexNowOn bool

func indexNow(urls []string) {
	if !indexNowOn || len(urls) == 0 {
		return
	}
	if len(urls) > 10000 { // the most one request takes
		urls = urls[:10000]
	}
	host := strings.TrimSuffix(publicURL[strings.Index(publicURL, "://")+3:], publicPath)
	body, err := json.Marshal(map[string]any{"host": host, "key": indexNowKey, "keyLocation": publicURL + indexNowKey + ".txt", "urlList": urls})
	if err != nil {
		return
	}
	go func() {
		c := &http.Client{Timeout: 30 * time.Second}
		resp, err := c.Post("https://api.indexnow.org/indexnow", "application/json; charset=utf-8", bytes.NewReader(body))
		if err != nil {
			log.Printf("indexnow: %v", err)
			return
		}
		resp.Body.Close()
		log.Printf("indexnow: %d pages sent, answer %d", len(urls), resp.StatusCode)
	}()
}

// changedPages: the addresses of pages that are new or whose title / description / summary changed since the last
// build this service loaded (the sections when it has none yet, after a restart).
func (s *store) changedPages(pages map[string]map[string]entry, intl map[string]intlPage) []string {
	var out []string
	if s.version == "" {
		for sec := range sections {
			if sec == "" {
				out = append(out, publicURL)
			} else {
				out = append(out, publicURL+"stats/"+sec)
			}
		}
	} else {
		for kind, m := range pages {
			old := s.pages[kind]
			for slug, e := range m {
				if o, ok := old[slug]; e.index && (!ok || o != e) {
					out = append(out, publicURL+kindPath[kind]+"/"+slug)
				}
			}
		}
		for k, ip := range intl {
			if o, ok := s.intl[k]; !ok || o.Title != ip.Title || o.Desc != ip.Desc || o.HTML != ip.HTML {
				out = append(out, publicURL+"stats/"+k)
			}
		}
	}
	sort.Strings(out)
	return out
}

func (s *store) refresh() {
	s.mu.RLock()
	fresh := time.Since(s.checked) < 30*time.Second
	s.mu.RUnlock()
	if fresh {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if time.Since(s.checked) < 30*time.Second {
		return
	}
	s.checked = time.Now()

	if st, err := os.Stat(filepath.Join(s.site, "index.html")); err == nil && !st.ModTime().Equal(s.indexMod) {
		if b, err := os.ReadFile(filepath.Join(s.site, "index.html")); err == nil {
			s.indexHTML, s.indexMod = string(b), st.ModTime()
			log.Printf("index.html reloaded (%d bytes)", len(b))
		}
	}

	var latest struct {
		Version string `json:"version"`
	}
	b, err := os.ReadFile(filepath.Join(s.stats, "latest.json"))
	if err != nil || json.Unmarshal(b, &latest) != nil || latest.Version == "" || latest.Version == s.version || latest.Version == s.failed {
		return
	}
	hub := filepath.Join(s.stats, latest.Version, "hub")
	pages := map[string]map[string]entry{}
	order := map[string][]string{}
	for _, kind := range append(requiredKinds, "league") {
		f, err := os.Open(filepath.Join(hub, "seo", kind+".tsv"))
		if err != nil && kind == "league" {
			pages[kind] = map[string]entry{}
			continue
		}
		if err != nil {
			log.Printf("stats %s: no %s.tsv (%v); keeping the previous build", latest.Version, kind, err)
			s.failed = latest.Version
			return
		}
		m := map[string]entry{}
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 1<<20), 1<<20)
		for sc.Scan() {
			p := strings.Split(sc.Text(), "\t")
			if len(p) < 4 || p[0] == "" {
				continue
			}
			e := entry{title: p[1], desc: p[2], index: p[3] == "1", games: gamesFromDesc(p[2])}
			if len(p) > 4 {
				e.summary = p[4]
			}
			m[p[0]] = e
			order[kind] = append(order[kind], p[0])
		}
		f.Close()
		pages[kind] = m
	}
	alias := map[string]map[string]string{}
	var a struct {
		Team   map[string]string `json:"team"`
		League map[string]string `json:"league"`
		Game   map[string]string `json:"game"`
	}
	if b, err := os.ReadFile(filepath.Join(hub, "alias.json")); err == nil && json.Unmarshal(b, &a) == nil {
		alias["team"], alias["league"], alias["game"] = a.Team, a.League, a.Game
	}
	// worlds.json, worlds.2025.json, msi.all.json... -> "worlds", "worlds/2025", "msi/all"
	intl := map[string]intlPage{}
	if files, err := filepath.Glob(filepath.Join(hub, "seo", "pages", "*.json")); err == nil {
		for _, f := range files {
			var ip intlPage
			if b, err := os.ReadFile(f); err == nil && json.Unmarshal(b, &ip) == nil && ip.Title != "" {
				intl[strings.Replace(strings.TrimSuffix(filepath.Base(f), ".json"), ".", "/", 1)] = ip
			}
		}
	}
	changed := s.changedPages(pages, intl)
	if s.version == "" {
		changed = startupPriorityURLs(changed, pages, order)
	}
	indexNow(changed)
	s.pages, s.order, s.alias, s.version, s.intl = pages, order, alias, latest.Version, intl
	s.ratings = loadRatings(hub)
	s.logos = loadSlugSet(filepath.Join(hub, "logos.json"))
	s.photos = loadSlugSet(filepath.Join(hub, "photos.json"))
	s.champByName = buildChampSlugMap(pages["champ"])
	s.clearSSRCache(latest.Version)
	log.Printf("stats %s loaded: %d teams, %d players, %d events, %d matches, %d champions, %d leagues",
		latest.Version, len(pages["team"]), len(pages["player"]), len(pages["event"]), len(pages["game"]), len(pages["champ"]), len(pages["league"]))
}

var (
	reTitle = regexp.MustCompile(`(?s)<title>.*?</title>`)
	reDesc  = regexp.MustCompile(`(?s)<meta\s+name="description"\s+content="[^"]*"\s*/?>`)
	// the site-wide versions of these in index.html make way for the page's own
	reSiteTags = regexp.MustCompile(`(?is)\s*(<link\s+rel="canonical"[^>]*>|<link\s+rel="alternate"\s+hreflang=[^>]*>|<meta\s+(property="og:|name="twitter:)[^>]*>|<script\s+type="application/ld\+json">.*?</script>)`)
	reNoscript = regexp.MustCompile(`(?is)\s*<noscript>.*?</noscript>`)
	// index.html's #root: empty, or (the web build, vite.config.ts) holding the home page's heading
	reRoot = regexp.MustCompile(`(?s)<div id="root">.*?</div>`)
)

// Links in every page's <noscript> summary (paths under the site's root)
var noscriptLinks = [][2]string{
	{"", "RiftWise"}, {"matches", "Live matches"}, {"stats/worlds", "Worlds"}, {"stats/worlds/all", "Every Worlds winner"}, {"stats/msi", "MSI"},
	{"stats/first-stand", "First Stand"}, {"stats/rankings", "Power Rankings"}, {"stats/best", "Best games"}, {"stats/tournaments", "Tournaments"},
	{"stats/leagues", "Leagues"}, {"stats/champions", "Champions"}, {"stats/patches", "Patches"}, {"stats/records", "Records"},
	{"stats/titles", "Title winners"}, {"stats/compare", "Compare"}, {"stats/prep", "Match prep"}, {"stats/draft", "Draft board"},
	{"stats/counters", "Counters"}, {"stats/synergy", "Duo synergies"}, {"stats/tiers", "Tier list"}, {"stats/items", "Item history"},
	{"stats/moves", "Roster moves"}, {"stats/weekly", "Weekly recap"}, {"stats/gm", "Roster builder"}, {"stats/pickem", "Pick'Em"}, {"stats/teams", "Teams"}, {"stats/players", "Players"},
	{"stats/finder", "Game finder"}, {"schedule", "Schedule"}, {"results", "Results"}, {"stats/data", "CSV data"}, {"team/t1", "T1"}, {"team/geng", "Gen.G"},
	{"team/bilibili-gaming", "BLG"}, {"team/g2-esports", "G2"}, {"team/fnatic", "Fnatic"}, {"player/faker", "Faker"},
	{"player/chovy", "Chovy"}, {"player/caps", "Caps"}, {"player/keria", "Keria"}, {"player/ruler", "Ruler"},
}

// page returns index.html with this page's title, description and preview tags.
// What a stats page is about, for search engines (schema.org): a player is a Person, a team a SportsTeam, a
// tournament or a match a SportsEvent, a league a SportsOrganization. nil for the rest.
func aboutOf(kind, title string) map[string]any {
	name := strings.TrimSuffix(title, " | RiftWise")
	if i := strings.Index(name, " – "); i > 0 {
		name = name[:i] // "Faker – pro stats, champions and career" -> "Faker"
	}
	types := map[string]string{"player": "Person", "team": "SportsTeam", "event": "SportsEvent", "game": "SportsEvent", "league": "SportsOrganization"}
	t, ok := types[kind]
	if !ok || name == "" {
		return nil
	}
	about := map[string]any{"@type": t, "name": name}
	if t != "Person" {
		about["sport"] = "League of Legends esports"
	}
	return about
}

func withAbout(m map[string]any, about map[string]any) map[string]any {
	if about != nil {
		m["about"] = about
	}
	return m
}

// maxTitle: search results cut longer titles, and Bing's site scan flags them.
const maxTitle = 65

const brand = " | RiftWise"

var reNote = regexp.MustCompile(`\s*\([^()]*\)`)

// fitTitle keeps a page title within maxTitle characters, losing the least useful part first: Leaguepedia's notes
// ("ACL eSports (Spanish Team)"), then the part after " – " when what comes before it says enough (else the end of
// that part, cut at a word), then the brand, and as a last resort the end of the title.
func fitTitle(title string) string {
	n := utf8.RuneCountInString
	if n(title) <= maxTitle {
		return title
	}
	body := strings.TrimSuffix(title, brand)
	hasBrand := body != title
	body = strings.TrimSpace(reNote.ReplaceAllString(body, ""))
	room := maxTitle
	if hasBrand {
		room -= n(brand)
	}
	if n(body) > room {
		if i := strings.Index(body, " – "); i > 0 {
			head, tail := body[:i], body[i+len(" – "):]
			body = head
			if n(head) < 30 {
				if t := cutWords(tail, room-n(head)-3); t != "" {
					body = head + " – " + t
				}
			}
		}
	}
	if n(body) > room && hasBrand {
		hasBrand, room = false, maxTitle
	}
	if n(body) > room {
		body = cutWords(body, room-1) + "…"
	}
	if hasBrand {
		return body + brand
	}
	return body
}

// cutWords shortens s to at most max characters at a word break (and drops a dangling separator).
func cutWords(s string, max int) string {
	r := []rune(s)
	if max <= 0 {
		return ""
	}
	if len(r) <= max {
		return s
	}
	cut := string(r[:max])
	if r[max] == ' ' {
		return strings.TrimRight(cut, " –-:,·")
	}
	if i := strings.LastIndex(cut, " "); i > 0 {
		cut = cut[:i]
	}
	return strings.TrimRight(cut, " –-:,·")
}

// pageLang: the page's language (riftwise.gg/<seg>/...; empty for English) and every language's address of it.
type pageLang struct {
	lang, seg string
	alts      [][2]string
}

func (s *store) page(title, desc, canonical string, index bool, og string, about map[string]any, extra *intlPage, pl pageLang, summary string) string {
	s.mu.RLock()
	doc, ver := s.indexHTML, s.version
	s.mu.RUnlock()
	if doc == "" {
		return ""
	}
	t, d, c := html.EscapeString(title), html.EscapeString(desc), html.EscapeString(canonical)
	// the <title> is kept short for search results; link previews (og / twitter) show the whole one
	doc = reTitle.ReplaceAllLiteralString(doc, "<title>"+html.EscapeString(fitTitle(title))+"</title>")
	doc = reDesc.ReplaceAllLiteralString(doc, `<meta name="description" content="`+d+`" />`)
	doc = reSiteTags.ReplaceAllLiteralString(doc, "")
	doc = reNoscript.ReplaceAllLiteralString(doc, "")
	if pl.lang != "" {
		doc = strings.Replace(doc, `<html lang="en">`, `<html lang="`+pl.lang+`">`, 1)
	}
	var tags strings.Builder
	tags.WriteString(`<link rel="canonical" href="` + c + `" />` + "\n")
	if index {
		for _, a := range pl.alts {
			tags.WriteString(`    <link rel="alternate" hreflang="` + a[0] + `" href="` + html.EscapeString(a[1]) + `" />` + "\n")
		}
	}
	if v := ver; v != "" {
		// the app starts loading this build's files without asking for stats/latest.json first
		tags.WriteString(`    <meta name="rw-stats" content="` + html.EscapeString(v) + `" />` + "\n")
	}
	tags.WriteString(`    <meta property="og:type" content="website" />` + "\n")
	tags.WriteString(`    <meta property="og:site_name" content="RiftWise" />` + "\n")
	tags.WriteString(`    <meta property="og:title" content="` + t + `" />` + "\n")
	tags.WriteString(`    <meta property="og:description" content="` + d + `" />` + "\n")
	tags.WriteString(`    <meta property="og:url" content="` + c + `" />` + "\n")
	// the page's own preview picture (og.go), else the icon
	img, card := publicURL+"icon-512.png?v=2", "summary"
	if og != "" {
		img, card = publicURL+og, "summary_large_image"
		tags.WriteString(`    <meta property="og:image:width" content="1200" />` + "\n")
		tags.WriteString(`    <meta property="og:image:height" content="630" />` + "\n")
	}
	tags.WriteString(`    <meta property="og:image" content="` + img + `" />` + "\n")
	tags.WriteString(`    <meta name="twitter:card" content="` + card + `" />` + "\n")
	tags.WriteString(`    <meta name="twitter:title" content="` + t + `" />` + "\n")
	tags.WriteString(`    <meta name="twitter:description" content="` + d + `" />` + "\n")
	tags.WriteString(`    <meta name="twitter:image" content="` + img + `" />` + "\n")
	if !index {
		tags.WriteString(`    <meta name="robots" content="noindex" />` + "\n")
	} else if ld, err := json.Marshal(withAbout(map[string]any{
		"@context": "https://schema.org", "@type": "WebPage", "name": title, "description": desc, "url": canonical, "inLanguage": map[bool]string{true: pl.lang, false: "en"}[pl.lang != ""],
		"isPartOf": map[string]any{"@type": "WebSite", "name": "RiftWise", "alternateName": []string{"RiftWise.gg", "RiftWise Pro LoL Stats"}, "url": publicURL},
	}, about)); err == nil {
		tags.WriteString(`    <script type="application/ld+json">` + string(ld) + `</script>` + "\n")
		if extra != nil {
			for _, x := range extra.LD {
				tags.WriteString(`    <script type="application/ld+json">` + string(x) + `</script>` + "\n")
			}
		}
	}
	tags.WriteString("  </head>")
	doc = strings.Replace(doc, "</head>", tags.String(), 1)
	var ns strings.Builder
	// the page's main heading and Wave-1 SSR content sit inside #root (crawlers skip <noscript>); React replaces #root cleanly on mount.
	h1 := html.EscapeString(strings.TrimSuffix(title, brand))
	ns.WriteString(`<div id="root"><h1 style="font:600 16px system-ui,sans-serif;color:#c8aa6e;margin:16px">` + h1 + `</h1>`)
	if summary != "" {
		// the page in a few sentences with numbers, readable without scripts (the app replaces it like the heading)
		ns.WriteString(`<p style="font:14px/1.5 system-ui,sans-serif;color:#b9b0dc;margin:0 16px 16px;max-width:60em">` + html.EscapeString(summary) + `</p>`)
	}
	if extra != nil && extra.HTML != "" {
		ns.WriteString(`<div data-rw-ssr="1" style="font:14px/1.55 system-ui,sans-serif;color:#b9b0dc;margin:0 16px 24px;max-width:72rem">` + extra.HTML + `</div>`)
	}
	ns.WriteString(`</div>`)
	ns.WriteString(`<noscript><main><p><strong>` + t + `</strong></p><p>` + d + `</p>`)
	ns.WriteString(`<nav aria-label="RiftWise">`)
	for i, l := range noscriptLinks {
		if i > 0 {
			ns.WriteString(" · ")
		}
		ns.WriteString(`<a href="` + publicPath + map[bool]string{true: pl.seg + "/", false: ""}[pl.seg != ""] + l[0] + `">` + l[1] + `</a>`)
	}
	ns.WriteString(` · <a href="https://lolworlds.com/">LoL Worlds 24/7 stream</a></nav></main></noscript>`)
	return reRoot.ReplaceAllLiteralString(doc, ns.String())
}

func (s *store) serve(w http.ResponseWriter, r *http.Request) {
	s.refresh()
	rest := strings.TrimPrefix(r.URL.Path, basePath)
	if clean := strings.TrimRight(rest, "*)]'\""); clean != rest {
		to := publicPath + strings.TrimLeft(clean, "/")
		if r.URL.RawQuery != "" {
			to += "?" + r.URL.RawQuery
		}
		http.Redirect(w, r, to, http.StatusMovedPermanently)
		return
	}
	// riftwise.gg/<lang>/...: the same page in another language (i18n.go)
	seg, lang, rest := splitLang(rest)
	parts := strings.Split(strings.Trim(rest, "/"), "/")
	langRoot := publicPath + map[bool]string{true: seg + "/", false: ""}[seg != ""]
	// Broken crawler relative links (/player/kazze/null, /zh-tw/team/null) and guessed download URLs
	// (/stats/download, /stats/data/download, /stats/data/2018) forward to the canonical page.
	if len(parts) == 2 && kinds[parts[0]] != "" && (parts[1] == "null" || parts[1] == "undefined") {
		http.Redirect(w, r, langRoot, http.StatusMovedPermanently)
		return
	}
	if len(parts) == 3 && kinds[parts[0]] != "" && (parts[2] == "null" || parts[2] == "undefined") {
		http.Redirect(w, r, langRoot+parts[0]+"/"+parts[1], http.StatusMovedPermanently)
		return
	}
	if len(parts) == 3 && parts[0] == "match" && len(parts[2]) == 1 && parts[2][0] >= '1' && parts[2][0] <= '9' {
		http.Redirect(w, r, langRoot+"match/"+strings.ToLower(parts[1])+"?g="+parts[2], http.StatusMovedPermanently)
		return
	}
	if len(parts) == 3 && (parts[0] == "player" || parts[0] == "team") && (strings.HasPrefix(strings.ToLower(parts[2]), "tournament-") || strings.ToLower(parts[2]) == "data") {
		http.Redirect(w, r, langRoot+parts[0]+"/"+strings.ToLower(parts[1]), http.StatusMovedPermanently)
		return
	}
	if parts[0] == "stats" && ((len(parts) == 2 && (parts[1] == "download" || parts[1] == "downloads" || parts[1] == "csv")) || (len(parts) == 3 && parts[1] == "data")) {
		to := langRoot + "stats/data"
		q := r.URL.RawQuery
		if len(parts) == 3 && isYear(parts[2]) && q == "" {
			q = "year=" + parts[2]
		}
		if q != "" {
			to += "?" + q
		}
		http.Redirect(w, r, to, http.StatusMovedPermanently)
		return
	}
	if len(parts) == 1 && parts[0] == "compare" {
		to := langRoot + "stats/compare"
		q := r.URL.Query()
		if q.Get("teams") == "" && q.Get("players") == "" && (q.Get("a") != "" || q.Get("b") != "") {
			to += "?teams=" + q.Get("a") + "," + q.Get("b")
			if p := q.Get("p"); p != "" {
				to += "&p=" + p
			}
		} else if r.URL.RawQuery != "" {
			to += "?" + r.URL.RawQuery
		}
		http.Redirect(w, r, to, http.StatusMovedPermanently)
		return
	}
	if len(parts) == 1 && parts[0] == "pickem" {
		to := langRoot + "stats/pickem"
		if r.URL.RawQuery != "" {
			to += "?" + r.URL.RawQuery
		}
		http.Redirect(w, r, to, http.StatusMovedPermanently)
		return
	}
	if len(parts) == 1 && parts[0] == "synergy" {
		to := langRoot + "stats/synergy"
		if r.URL.RawQuery != "" {
			to += "?" + r.URL.RawQuery
		}
		http.Redirect(w, r, to, http.StatusMovedPermanently)
		return
	}
	if canon, ok := legacyEntityPath[parts[0]]; ok && (len(parts) == 2 || len(parts) == 3) && parts[1] != "" {
		to := langRoot + canon + "/" + strings.ToLower(parts[1]) + yearSuffix(parts)
		if r.URL.RawQuery != "" {
			to += "?" + r.URL.RawQuery
		}
		http.Redirect(w, r, to, http.StatusMovedPermanently)
		return
	}
	status, title, desc, index, og, summary := http.StatusOK, "", "", true, "", ""
	var about map[string]any
	var extra *intlPage

	switch {
	case parts[0] == "":
		// the home page (riftwise.gg/ and riftwise.gg/ko/): the stats front page with <meta name="rw-stats">
		title, desc, og = sections[""][0]+" | RiftWise", sections[""][1], "og/home.png"
	case parts[0] == "stats" && len(parts) == 1:
		// the stats front page became the site's home (0.8.0): one address for it, with the search it was opened with
		to := publicPath + map[bool]string{true: seg + "/", false: ""}[seg != ""]
		if r.URL.RawQuery != "" {
			to += "?" + r.URL.RawQuery
		}
		http.Redirect(w, r, to, http.StatusMovedPermanently)
		return
	case parts[0] == "og":
		s.serveOG(w, r)
		return
	case len(parts) == 1 && parts[0] == "about":
		title = "About RiftWise: made by Kyle \"Dr. Monocle\" Hoover | RiftWise"
		desc = "Who makes RiftWise, why, and its promises: free forever, no ads, no selling data, no account needed."
		og = "og/home.png"
	case tabPages[parts[0]].name != "":
		// the app's other tabs (tabs.go): /schedule, /schedule/<league>, /results, /stream, /news, ...
		info, tx, ok := tabPage(parts)
		if !ok {
			status, title, desc, index = http.StatusNotFound, "Page not found | RiftWise", sections[""][1], false
			break
		}
		title, desc, index, extra, og = info.title, info.desc, info.index, tx, "og/home.png"
		// the live scores shared on a match day: today's matches with their chances (og_today.go), at an address for
		// the day, so a post shows that day's card and not one a site kept from days before
		if len(parts) == 1 && parts[0] == "matches" && len(soonMatches(loadSchedule(), time.Now())) > 0 {
			og = "og/today.png?d=" + time.Now().UTC().Format("2006-01-02")
		}
	case len(parts) == 1 && parts[0] == "overlay":
		// the stream overlay (OBS browser source): the app, not for search engines
		title, desc, index = "RiftWise stream overlay", "Win chances, form and the live score of one matchup, for a stream.", false
	case len(parts) == 1 && parts[0] == "embed":
		// shareable iframe widget card (/embed?teams=t1,geng, ?mode=rankings, ...): the app, not for search engines
		title, desc, index = "RiftWise embeddable LoL stats card", "Embeddable League of Legends matchup, player, roster and power rankings card from RiftWise.", false
	case parts[0] == "stats":
		sec := ""
		if len(parts) > 1 {
			sec = parts[1]
		}
		info, ok := sections[sec]
		if !ok || len(parts) > 3 || (len(parts) == 3 && !sectionYear(sec, parts[2])) {
			status, title, desc, index = http.StatusNotFound, "Page not found | RiftWise", sections[""][1], false
			break
		}
		title, desc = info[0]+" | RiftWise", info[1]
		og = "og/stats/" + sec + ".png"
		if sec == "" {
			og = "og/home.png"
		}
		if len(parts) == 3 && intlNames[sec] != "" {
			name := intlNames[sec]
			if parts[2] == "all" {
				title = "LoL " + name + ": every year in numbers | RiftWise"
				desc = "Every League of Legends " + name + " together: most titles, kills, games played and appearances, the champions that keep winning or losing, and the biggest games."
			} else {
				title = "LoL " + name + " " + parts[2] + ": facts and stats | RiftWise"
				desc = "League of Legends " + name + " " + parts[2] + " on one page: the standout stats from every game."
				if sec == "worlds" {
					title = "LoL Worlds " + parts[2] + ": facts, Swiss stage and bracket picker | RiftWise"
					desc = "The League of Legends World Championship " + parts[2] + " on one page: the standout stats from every game, the Swiss stage and the bracket, with each team's chances."
				}
			}
		} else if len(parts) == 3 {
			title = "Pro LoL tournaments in " + parts[2] + " | RiftWise"
			desc = "Every professional League of Legends tournament in " + parts[2] + ": results, brackets, standings and stats."
		}
		if intlNames[sec] != "" {
			s.mu.RLock()
			ip, ok := s.intl[strings.Join(parts[1:], "/")]
			s.mu.RUnlock()
			if ok {
				title, desc, extra = ip.Title, ip.Desc, &ip
			}
		}
		if extra == nil && sec != "" {
			crumbs := [][2]string{{"RiftWise", publicURL}, {strings.TrimSuffix(info[0], brand), publicURL + "stats/" + sec}}
			if len(parts) == 3 {
				crumbs = append(crumbs, [2]string{parts[2], publicURL + strings.Join(parts, "/")})
			}
			extra = &intlPage{LD: []json.RawMessage{breadcrumbs(crumbs)}}
		}
	case (len(parts) == 2 || (len(parts) == 3 && ((parts[0] == "league" && isYear(parts[2])) || isEntityTab(parts)))) && kinds[parts[0]] != "":
		kind, slug := kinds[parts[0]], strings.ToLower(parts[1])
		tab, tabbed := entityTab(parts)
		s.mu.RLock()
		e, ok := s.pages[kind][slug]
		to := s.alias[kind][slug]
		s.mu.RUnlock()
		if !ok && to == "" {
			to = resolveAliasSlug(kind, slug)
		}
		if !ok && to == "" {
			to = s.resolveSlugFallback(kind, slug)
		}
		if !ok && to != "" {
			s.mu.RLock()
			if next := s.alias[kind][to]; next != "" {
				to = next
			}
			s.mu.RUnlock()
		}
		if !ok && to != "" && to != slug && (kind == "team" || kind == "league" || kind == "event" || kind == "player" || kind == "game") {
			target := langRoot + parts[0] + "/" + to + yearSuffix(parts)
			if r.URL.RawQuery != "" {
				target += "?" + r.URL.RawQuery
			}
			http.Redirect(w, r, target, http.StatusMovedPermanently)
			return
		}
		if !ok && kind == "game" && len(parts) == 2 {
			if tPath, tQuery := s.resolveMatchRedirect(slug); tPath != "" {
				target := langRoot + tPath
				q := r.URL.RawQuery
				if tQuery != "" && q == "" {
					q = tQuery
				}
				if q != "" {
					target += "?" + q
				}
				http.Redirect(w, r, target, http.StatusMovedPermanently)
				return
			}
		}
		if !ok && kind == "league" {
			e, ok = s.bareLeague(slug)
		}
		if !ok && kind == "game" && len(parts) == 2 {
			e, ok = riotMatchEntry(slug)
		}
		if !ok {
			status, title, desc, index = http.StatusNotFound, "Page not found | RiftWise", sections[""][1], false
			break
		}
		title, desc, index = e.title, e.desc, e.index
		baseTitle := title
		if lang == "" && len(parts) == 2 {
			summary = e.summary // English sentences: the English page only
		}
		og = "og/" + parts[0] + "/" + slug + ".png"
		langRootAbs := langPublicBase(seg)
		pageCanonical := langRootAbs + strings.Trim(rest, "/")
		if len(parts) == 2 {
			about = aboutOf(kind, baseTitle)
			extra = &intlPage{LD: []json.RawMessage{entityCrumbs(kind, baseTitle, pageCanonical)}}
			if lang == "" && index && r.URL.RawQuery == "" {
				title, desc = s.enrichEntityMeta(kind, slug, title, desc)
			}
		}
		if tabbed { // one tab of the page: /team/t1/matches
			name := englishName(baseTitle)
			if lang == "" {
				title = strings.ReplaceAll(tab[0], "{name}", name) + brand
				desc = strings.ReplaceAll(tab[1], "{name}", name)
			} // (another language: localize() puts the tab's name after the page's)
			about = aboutOf(kind, name+brand)
			extra = &intlPage{LD: []json.RawMessage{entityTabCrumbs(kind, name, langRootAbs+strings.Join(parts[:2], "/"), strings.ToLower(parts[2]), pageCanonical)}}
		} else if len(parts) == 3 { // one season of a league: /league/lck/2025
			name := strings.TrimSuffix(baseTitle, " | RiftWise")
			if i := strings.Index(name, " – "); i > 0 {
				name = name[:i] // "LCK – every season, champions and results" -> "LCK"
			}
			title = name + " " + parts[2] + " season | RiftWise"
			desc = parts[2] + ": " + desc
			index = false // the league page itself is the one to list
		}
	default:
		http.NotFound(w, r)
		return
	}

	pl := pageLang{lang: lang, seg: seg}
	path := strings.Trim(rest, "/")
	canonical := publicURL + path
	if seg != "" {
		canonical = publicURL + seg + "/" + path
	}
	if r.URL.RawQuery != "" {
		index = false
	}
	if status == http.StatusOK {
		if lang != "" {
			title, desc = localize(lang, parts, title, desc)
		}
		if index && (parts[0] == "" || parts[0] == "stats" || kinds[parts[0]] != "") {
			ssr := s.buildSSR(seg, lang, parts, strings.TrimSuffix(title, brand), desc, canonical)
			if ssr.html != "" && (extra == nil || extra.HTML == "") {
				if extra == nil {
					extra = &intlPage{}
				}
				extra.HTML = ssr.html
				summary = "" // full SSR <article> supersedes short 5th-column summary
			}
			if len(ssr.lds) > 0 {
				if extra == nil {
					extra = &intlPage{}
				}
				merged := make([]json.RawMessage, 0, len(extra.LD)+len(ssr.lds))
				merged = append(merged, extra.LD...)
				merged = append(merged, ssr.lds...)
				extra.LD = merged
			}
		}
		pl.alts = alternates(path)
	}
	body := s.page(title, desc, canonical, index, og, about, extra, pl, summary)
	if body == "" {
		http.Error(w, "RiftWise is starting, try again in a moment", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	if status == http.StatusOK {
		// Browsers always revalidate HTML while Cloudflare caches clean 200 SSR shells briefly (60s fresh + 120s SWR) so deploys propagate within ~1-3m.
		w.Header().Set("CDN-Cache-Control", "public, max-age=60, stale-while-revalidate=120")
	}
	w.WriteHeader(status)
	if r.Method != http.MethodHead {
		w.Write([]byte(body))
	}
}

var reSlug = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,100}$`)

// bareLeague: a league the build wrote a page for but left out of league.tsv because none of its games are in the
// catalog (small leagues known only from their tournament list, ~190 of them). The app shows their tournaments, so
// the page is served like any other, kept out of search engines (noindex, not in the sitemap).
func (s *store) bareLeague(slug string) (entry, bool) {
	s.mu.RLock()
	ver := s.version
	s.mu.RUnlock()
	if ver == "" || !reSlug.MatchString(slug) {
		return entry{}, false
	}
	b, err := os.ReadFile(filepath.Join(s.stats, ver, "hub", "league", slug+".json"))
	if err != nil {
		return entry{}, false
	}
	var l struct {
		L      string            `json:"l"`
		Events []json.RawMessage `json:"events"`
	}
	if json.Unmarshal(b, &l) != nil || l.L == "" {
		return entry{}, false
	}
	return entry{title: l.L + " – tournaments | RiftWise",
		desc: l.L + ": " + strconv.Itoa(len(l.Events)) + " tournaments, with their dates and stages. No game stats for this league yet."}, true
}

// Sitemaps: riftwise.gg/sitemap.xml lists the pieces (riftwise.gg/sitemap-<kind>-<n>.xml).
func (s *store) sitemap(w http.ResponseWriter, r *http.Request) {
	s.refresh()
	name := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, basePath), ".xml")
	s.mu.RLock()
	defer s.mu.RUnlock()
	lastmod := ""
	if len(s.version) >= 8 {
		lastmod = s.version[:4] + "-" + s.version[4:6] + "-" + s.version[6:8]
	}
	w.Header().Set("Content-Type", "application/xml; charset=utf-8")
	w.Header().Set("Cache-Control", "public, max-age=3600")
	if name == "sitemap" {
		fmt.Fprint(w, `<?xml version="1.0" encoding="UTF-8"?>`+"\n"+`<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`+"\n")
		if lastmod != "" {
			fmt.Fprintf(w, "<sitemap><loc>%ssitemap-sections-1.xml</loc><lastmod>%s</lastmod></sitemap>\n", publicURL, lastmod)
		} else {
			fmt.Fprintf(w, "<sitemap><loc>%ssitemap-sections-1.xml</loc></sitemap>\n", publicURL)
		}
		for _, kind := range []string{"team", "player", "event", "league", "champ", "game"} {
			n := len(s.sitemapKindSlugs(kind))
			for i := 1; i <= (n+perMap-1)/perMap; i++ {
				fmt.Fprintf(w, "<sitemap><loc>%ssitemap-%s-%d.xml</loc><lastmod>%s</lastmod></sitemap>\n", publicURL, kind, i, lastmod)
			}
		}
		for _, extraMap := range []struct {
			name string
			n    int
		}{
			{"tabs", len(s.entityTabURLs())},
			{"intl", len(s.intlURLs())},
		} {
			for i := 1; i <= (extraMap.n+perMap-1)/perMap; i++ {
				fmt.Fprintf(w, "<sitemap><loc>%ssitemap-%s-%d.xml</loc><lastmod>%s</lastmod></sitemap>\n", publicURL, extraMap.name, i, lastmod)
			}
		}
		fmt.Fprint(w, "</sitemapindex>\n")
		return
	}
	p := strings.Split(strings.TrimPrefix(name, "sitemap-"), "-")
	if len(p) != 2 {
		http.NotFound(w, r)
		return
	}
	part, err := strconv.Atoi(p[1])
	if err != nil || part < 1 {
		http.NotFound(w, r)
		return
	}
	fmt.Fprint(w, `<?xml version="1.0" encoding="UTF-8"?>`+"\n"+`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`+"\n")
	writeURL := func(rel string, withMod bool) {
		if withMod && lastmod != "" {
			fmt.Fprintf(w, "<url><loc>%s%s</loc><lastmod>%s</lastmod></url>\n", publicURL, html.EscapeString(rel), lastmod)
			return
		}
		fmt.Fprintf(w, "<url><loc>%s%s</loc></url>\n", publicURL, html.EscapeString(rel))
	}
	if p[0] == "sections" {
		for sec := range sections {
			writeURL(map[bool]string{true: "", false: "stats/" + sec}[sec == ""], true)
		}
		// the tabs with a page worth finding, and each league on the schedule now
		for _, tab := range []string{"matches", "schedule", "results", "stream", "news"} {
			writeURL(tab, true)
		}
		for _, lg := range scheduleLeagues() {
			writeURL("schedule/"+lg, true)
		}
		// every year (and every year together) of Worlds, MSI and First Stand
		keys := make([]string, 0, len(s.intl))
		for k := range s.intl {
			if strings.Contains(k, "/") {
				keys = append(keys, k)
			}
		}
		sort.Strings(keys)
		for _, k := range keys {
			writeURL("stats/"+k, true)
		}
		writeURL("about", true)
	} else if p[0] == "tabs" || p[0] == "intl" {
		var list []string
		if p[0] == "tabs" {
			list = s.entityTabURLs()
		} else {
			list = s.intlURLs()
		}
		start, end := (part-1)*perMap, part*perMap
		if start < len(list) {
			if end > len(list) {
				end = len(list)
			}
			for _, rel := range list[start:end] {
				writeURL(rel, true)
			}
		}
	} else if _, ok := s.pages[p[0]]; ok {
		list := s.sitemapKindSlugs(p[0])
		start, end := (part-1)*perMap, part*perMap
		if start < len(list) {
			if end > len(list) {
				end = len(list)
			}
			for _, slug := range list[start:end] {
				fmt.Fprintf(w, "<url><loc>%s%s/%s</loc><lastmod>%s</lastmod></url>\n", publicURL, kindPath[p[0]], html.EscapeString(slug), lastmod)
			}
		}
	} else {
		http.NotFound(w, r)
		return
	}
	fmt.Fprint(w, "</urlset>\n")
}

func main() {
	site := flag.String("site", `C:\inetpub\riftwise.gg`, "the deployed RiftWise web folder (index.html)")
	stats := flag.String("stats", "", "the stats data folder (default: <site>\\stats)")
	public := flag.String("public", "https://riftwise.gg/", "the site's public address")
	addr := flag.String("addr", "127.0.0.1:8093", "listen address (IIS forwards to it)")
	logDir := flag.String("logs", "", "folder for pages.log (default: log to the console)")
	flag.StringVar(&scheduleURL, "schedule", scheduleURL, "the push service's schedule (for the /schedule and /results pages)")
	flag.BoolVar(&indexNowOn, "indexnow", true, "report new and changed pages to IndexNow after each stats build")
	flag.StringVar(&statusScripts, "scripts", statusScripts, "the stats build's folder (build_stats.log, audit_latest.json) for /status")
	flag.StringVar(&statusRelease, "release", statusRelease, "the release watcher's folder (status.json) for /status")
	flag.Parse()
	if *logDir != "" {
		os.MkdirAll(*logDir, 0o755)
		p := filepath.Join(*logDir, "pages.log")
		if st, err := os.Stat(p); err == nil && st.Size() > 5<<20 {
			os.Rename(p, p+".old")
		}
		if f, err := os.OpenFile(p, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644); err == nil {
			log.SetOutput(f)
		}
	}
	setPublic(*public)
	if *stats == "" {
		*stats = filepath.Join(*site, "stats")
	}
	s := &store{site: *site, stats: *stats}
	s.refresh()

	mux := http.NewServeMux()
	mux.HandleFunc(basePath+"pages/health", func(w http.ResponseWriter, r *http.Request) {
		s.refresh()
		s.mu.RLock()
		defer s.mu.RUnlock()
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		json.NewEncoder(w).Encode(map[string]any{
			"ok": s.indexHTML != "" && s.version != "", "version": version, "started": started.UTC().Format(time.RFC3339), "stats": s.version,
			"teams": len(s.pages["team"]), "players": len(s.pages["player"]), "events": len(s.pages["event"]),
			"matches": len(s.pages["game"]), "champions": len(s.pages["champ"]), "leagues": len(s.pages["league"]),
		})
	})
	mux.HandleFunc(basePath+"status", s.serveStatus)          // status.go
	mux.HandleFunc(basePath+"status.json", s.serveStatusJSON) // read by scripts/server/status_watch.ps1
	mux.HandleFunc(basePath, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if r.URL.Path == basePath+"calendar.ics" {
			serveCalendar(w, r) // calendar.go
			return
		}
		if r.URL.Path == basePath+"feed.xml" {
			s.serveFeed(w, r) // feed.go
			return
		}
		if r.URL.Path == basePath+"opensearch.xml" {
			serveOpenSearch(w) // ssr.go
			return
		}
		if strings.HasPrefix(r.URL.Path, basePath+"sitemap") && strings.HasSuffix(r.URL.Path, ".xml") {
			s.sitemap(w, r)
			return
		}
		s.serve(w, r)
	})
	srv := &http.Server{Addr: *addr, Handler: mux, ReadHeaderTimeout: 10 * time.Second, WriteTimeout: 30 * time.Second}
	log.Printf("riftwise-pages %s on %s, site %s, stats %s, public %s", version, *addr, *site, *stats, publicURL)
	log.Fatal(srv.ListenAndServe())
}

// intlNames: the international events with a page of their own (/stats/<section>[/<year>|/all]).
var intlNames = map[string]string{"worlds": "Worlds", "msi": "MSI", "first-stand": "First Stand"}

// sectionYear: what may follow a section in the address (a year for tournaments; a year or "all" for the events).
func sectionYear(sec, part string) bool {
	if intlNames[sec] != "" {
		return isYear(part) || part == "all"
	}
	return sec == "tournaments" && isYear(part)
}

func isYear(s string) bool {
	if len(s) != 4 {
		return false
	}
	for _, c := range s {
		if c < '0' || c > '9' {
			return false
		}
	}
	return true
}

// "/2025" for /league/<slug>/2025, so a renamed league's season address keeps its season
func isEntityTab(parts []string) bool {
	_, ok := entityTab(parts)
	return ok
}

func yearSuffix(parts []string) string {
	if len(parts) == 3 {
		return "/" + parts[2]
	}
	return ""
}
