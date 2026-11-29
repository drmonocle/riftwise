package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"
)

const indexHTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta
      name="description"
      content="RiftWise: live scores."
    />
    <title>RiftWise</title>
    <link rel="canonical" href="https://riftwise.gg/" />
    <meta property="og:title" content="Site-wide" />
    <script type="application/ld+json">{"site":1}</script>
  </head>
  <body><div id="root"></div><noscript><p>site-wide</p></noscript></body>
</html>`

func testSite(t *testing.T) *store {
	dir := t.TempDir()
	must := func(err error) {
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.WriteFile(filepath.Join(dir, "index.html"), []byte(indexHTML), 0o644))
	hub := filepath.Join(dir, "stats", "20261015000000", "hub")
	must(os.MkdirAll(filepath.Join(hub, "seo"), 0o755))
	must(os.WriteFile(filepath.Join(dir, "stats", "latest.json"), []byte(`{"version": "20261015000000"}`), 0o644))
	files := map[string]string{
		"team":   "t1\tT1 – stats | RiftWise\tT1: 1,216-644 & more <b>\t1\nsmall-team\tSmall – stats | RiftWise\tFew games\t0\nbig-team\tBig – stats | RiftWise\tBig.\t1\tBig has played 1,860 <pro> games.\n",
		"player": "faker\tFaker – pro stats | RiftWise\tFaker, Mid for T1.\t1\n",
		"event":  "worlds-2025\tWorlds 2025 | RiftWise\tWorlds 2025.\t1\nworlds-2026\tWorlds 2026 | RiftWise\tWorlds 2026.\t1\n",
		"game":   "worlds-2025-finals-1\tT1 vs KT | RiftWise\tT1 vs KT.\t1\nmsi-2024-main-event-finals-1\tGEN vs BLG | RiftWise\tGEN vs BLG.\t1\n",
		"champ":  "ahri\tAhri in pro play | RiftWise\tAhri.\t1\n",
		"league": "lck\tLCK – every season | RiftWise\tLCK.\t1\n",
	}
	for k, v := range files {
		must(os.WriteFile(filepath.Join(hub, "seo", k+".tsv"), []byte(v), 0o644))
	}
	must(os.MkdirAll(filepath.Join(hub, "seo", "pages"), 0o755))
	must(os.WriteFile(filepath.Join(hub, "seo", "pages", "worlds.2025.json"), []byte(`{"title": "Worlds 2025: results | RiftWise", "desc": "T1 won Worlds 2025.", "html": "<h2>Final standings</h2><ol><li>T1</li></ol>", "ld": [{"@type": "SportsEvent", "name": "League of Legends World Championship 2025"}]}`), 0o644))
	must(os.WriteFile(filepath.Join(hub, "alias.json"), []byte(`{"team": {"sk-telecom-t1": "t1"}, "league": {"worlds": "world-championship"}, "game": {"worlds-2025-scoreboards-1": "worlds-2025-finals-1"}}`), 0o644))
	// a league with tournaments but no games: a page of its own, not in league.tsv
	must(os.MkdirAll(filepath.Join(hub, "league"), 0o755))
	must(os.WriteFile(filepath.Join(hub, "league", "tiny-league.json"), []byte(`{"l": "Tiny League", "u": "tiny-league", "events": [{"n": "Tiny 2022"}, {"n": "Tiny 2023"}]}`), 0o644))
	// the push service's schedule: one finished and one coming Worlds match, one LCK match, a show without teams
	sched := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(testSchedule))
	}))
	t.Cleanup(sched.Close)
	scheduleURL = sched.URL
	schedCache.mu.Lock()
	schedCache.at, schedCache.events = time.Time{}, nil
	schedCache.mu.Unlock()
	s := &store{site: dir, stats: filepath.Join(dir, "stats")}
	s.refresh()
	return s
}

const testSchedule = `{"events": [
 {"startTime": "2026-10-24T13:00:00Z", "state": "completed", "type": "match", "blockName": "Swiss", "league": {"name": "Worlds", "slug": "worlds"},
  "match": {"id": "113", "teams": [{"name": "T1", "code": "T1", "result": {"gameWins": 1}}, {"name": "Dplus KIA", "code": "DK", "result": {"gameWins": 0}}], "strategy": {"count": 1}}},
 {"startTime": "2026-10-25T13:00:00Z", "state": "unstarted", "type": "match", "blockName": "Swiss", "league": {"name": "Worlds", "slug": "worlds"},
  "match": {"teams": [{"name": "Gen.G", "code": "GEN"}, {"name": "G2 Esports", "code": "G2"}], "strategy": {"count": 3}}},
 {"startTime": "2026-10-26T09:00:00Z", "state": "unstarted", "type": "match", "blockName": "Week 1", "league": {"name": "LCK", "slug": "lck"},
  "match": {"teams": [{"name": "Hanwha Life Esports", "code": "HLE"}, {"name": "KT Rolster", "code": "KT"}], "strategy": {"count": 3}}},
 {"startTime": "2026-10-25T12:00:00Z", "state": "inProgress", "type": "show", "league": {"name": "Worlds", "slug": "worlds"}, "match": {"teams": []}}
]}`

// The app's other tabs have pages of their own; the schedule and results carry the matches.
func TestTabPages(t *testing.T) {
	s := testSite(t)
	sch := get(s, "/riftwise/schedule").Body.String()
	for _, want := range []string{"<title>LoL esports schedule: today", "Gen.G vs G2 Esports (Bo3)", "Hanwha Life Esports vs KT Rolster", `"SportsEvent"`, `"BreadcrumbList"`, `<link rel="canonical" href="https://riftwise.gg/schedule" />`} {
		if !strings.Contains(sch, want) {
			t.Errorf("schedule: no %q", want)
		}
	}
	if strings.Contains(sch, "T1 1–0") {
		t.Error("schedule shows a result")
	}
	res := get(s, "/riftwise/results").Body.String()
	if !strings.Contains(res, "T1 1–0 Dplus KIA") || strings.Contains(res, "Gen.G vs") {
		t.Errorf("results: %s", res)
	}
	w := get(s, "/riftwise/schedule/worlds")
	if b := w.Body.String(); w.Code != 200 || !strings.Contains(b, "Worlds schedule: upcoming matches") || strings.Contains(b, "KT Rolster") {
		t.Errorf("worlds schedule %d: %s", w.Code, b)
	}
	if b := get(s, "/riftwise/schedule/nowhere").Body.String(); !strings.Contains(b, `content="noindex"`) {
		t.Error("a league with nothing on the schedule is indexed")
	}
	if b := get(s, "/riftwise/settings").Body.String(); !strings.Contains(b, `content="noindex"`) {
		t.Error("settings is indexed")
	}
	if w := get(s, "/riftwise/news/extra"); w.Code != http.StatusNotFound {
		t.Errorf("/news/extra: %d", w.Code)
	}
	if !strings.Contains(get(s, "/riftwise/sitemap-sections-1.xml").Body.String(), "<loc>https://riftwise.gg/schedule/lck</loc>") {
		t.Error("sitemap: no /schedule/lck")
	}
	for _, want := range []string{`"image":"https://riftwise.gg/og/home.png"`, `"performer":[`} {
		if !strings.Contains(sch, want) {
			t.Errorf("schedule SportsEvent missing %q", want)
		}
	}
	if b := get(s, "/riftwise/matches").Body.String(); !strings.Contains(b, "Gen.G vs G2 Esports") {
		t.Errorf("/matches SSR missing upcoming matchup: %s", b)
	}
}

func TestOffSeasonScheduleNoSoft404(t *testing.T) {
	s := testSite(t)
	completedOnly := `{"events": [
	 {"startTime": "2026-10-24T13:00:00Z", "state": "completed", "type": "match", "blockName": "Swiss", "league": {"name": "Worlds", "slug": "worlds"},
	  "match": {"id": "113", "teams": [{"name": "T1", "code": "T1", "result": {"gameWins": 1}}, {"name": "Dplus KIA", "code": "DK", "result": {"gameWins": 0}}], "strategy": {"count": 1}}},
	 {"startTime": "2026-10-23T09:00:00Z", "state": "completed", "type": "match", "blockName": "Finals", "league": {"name": "LCK", "slug": "lck"},
	  "match": {"id": "114", "teams": [{"name": "Gen.G", "code": "GEN", "result": {"gameWins": 3}}, {"name": "KT Rolster", "code": "KT", "result": {"gameWins": 1}}], "strategy": {"count": 5}}}
	]}`
	sched := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(completedOnly))
	}))
	t.Cleanup(sched.Close)
	scheduleURL = sched.URL
	schedCache.mu.Lock()
	schedCache.at, schedCache.events = time.Time{}, nil
	schedCache.mu.Unlock()

	sm := get(s, "/riftwise/sitemap-sections-1.xml").Body.String()
	if strings.Contains(sm, "/schedule/worlds") || strings.Contains(sm, "/schedule/lck") {
		t.Errorf("completed-only leagues leaked into sitemap: %s", sm)
	}

	w := get(s, "/riftwise/schedule/worlds").Body.String()
	for _, want := range []string{`content="noindex"`, "T1 1–0 Dplus KIA", "/results/worlds"} {
		if !strings.Contains(w, want) {
			t.Errorf("off-season /schedule/worlds missing %q", want)
		}
	}
	if strings.Contains(w, "Nothing on the schedule right now") {
		t.Error("off-season /schedule/worlds emitted thin stub")
	}

	sch := get(s, "/riftwise/schedule").Body.String()
	if strings.Contains(sch, `content="noindex"`) {
		t.Error("main /schedule should remain indexed during off-season")
	}
	for _, want := range []string{"off-season or between splits", "T1 1–0 Dplus KIA", "Gen.G 3–1 KT Rolster"} {
		if !strings.Contains(sch, want) {
			t.Errorf("off-season /schedule missing %q", want)
		}
	}
}

// The live scores, shared on a match day, show today's card at an address for the day; with no match soon, the
// site's own card.
func TestMatchesShareTodayCard(t *testing.T) {
	s := testSite(t)
	if b := get(s, "/riftwise/matches").Body.String(); !strings.Contains(b, `content="https://riftwise.gg/og/home.png"`) {
		t.Error("no match soon: not the site's card")
	}
	var e riotEvent
	if err := json.Unmarshal([]byte(`{"startTime": "`+time.Now().Add(time.Hour).UTC().Format(time.RFC3339)+`", "state": "unstarted", "type": "match",
	 "league": {"name": "Worlds", "slug": "worlds"}, "match": {"teams": [{"name": "T1", "code": "T1"}, {"name": "Gen.G", "code": "GEN"}], "strategy": {"count": 5}}}`), &e); err != nil {
		t.Fatal(err)
	}
	schedCache.mu.Lock()
	schedCache.at, schedCache.events = time.Now(), []riotEvent{e}
	schedCache.mu.Unlock()
	want := `<meta property="og:image" content="https://riftwise.gg/og/today.png?d=` + time.Now().UTC().Format("2006-01-02") + `" />`
	if b := get(s, "/riftwise/matches").Body.String(); !strings.Contains(b, want) {
		t.Errorf("a match in an hour: no %q", want)
	}
	if b := get(s, "/riftwise/schedule").Body.String(); strings.Contains(b, "og/today.png") {
		t.Error("the schedule took today's card")
	}
}

// A team's, player's and tournament's page tabs (/team/t1/matches) are pages of their own: their own title and
// description, the page's picture, crumbs under the page; an unknown tab is a 404, an old team name redirects.
func TestEntityTabs(t *testing.T) {
	s := testSite(t)
	w := get(s, "/riftwise/team/t1/matches")
	b := w.Body.String()
	for _, want := range []string{
		"<title>T1 matches: every series and head-to-head | RiftWise</title>",
		"Every pro series T1 has played",
		`<link rel="canonical" href="https://riftwise.gg/team/t1/matches" />`,
		`og/team/t1.png`,
		`"name":"Matches"`,
		`"item":"https://riftwise.gg/team/t1"`,
		`"name":"Teams"`,
	} {
		if !strings.Contains(b, want) {
			t.Errorf("/team/t1/matches %d: no %q", w.Code, want)
		}
	}
	if b := get(s, "/riftwise/player/faker/champions").Body.String(); !strings.Contains(b, "<title>Faker champion pool: every champion played") {
		t.Errorf("player tab: %s", b)
	}
	if b := get(s, "/riftwise/tournament/worlds-2025/stats").Body.String(); !strings.Contains(b, "Worlds 2025 stats: players, teams and records") {
		t.Errorf("tournament tab: %s", b)
	}
	if b := get(s, "/riftwise/ko/team/t1/history").Body.String(); !strings.Contains(b, `<html lang="ko">`) || !strings.Contains(b, "T1 · ") {
		t.Errorf("Korean tab: %s", b)
	}
	if b := get(s, "/riftwise/team/small-team/stats").Body.String(); !strings.Contains(b, `content="noindex"`) {
		t.Error("a small team's tab is indexed")
	}
	for _, p := range []string{"/riftwise/team/t1/career", "/riftwise/player/faker/history", "/riftwise/champion/ahri/stats", "/riftwise/team/nobody/stats"} {
		if w := get(s, p); w.Code != http.StatusNotFound {
			t.Errorf("%s: %d", p, w.Code)
		}
	}
	if w := get(s, "/riftwise/team/sk-telecom-t1/stats"); w.Code != http.StatusMovedPermanently || !strings.HasSuffix(w.Header().Get("Location"), "/team/t1/stats") {
		t.Errorf("old name: %d %s", w.Code, w.Header().Get("Location"))
	}
	if b := get(s, "/riftwise/stats/players").Body.String(); !strings.Contains(b, "<title>Every pro LoL player since 2011") {
		t.Errorf("players section: %s", b)
	}
}

// Stats pages say where they sit (schema.org BreadcrumbList).
func TestBreadcrumbs(t *testing.T) {
	s := testSite(t)
	ev := get(s, "/riftwise/tournament/worlds-2025").Body.String()
	if !strings.Contains(ev, `"BreadcrumbList"`) || !strings.Contains(ev, `"name":"Tournaments"`) || !strings.Contains(ev, `"item":"https://riftwise.gg/tournament/worlds-2025"`) {
		t.Errorf("tournament crumbs: %s", ev)
	}
	if b := get(s, "/riftwise/stats/records").Body.String(); !strings.Contains(b, `"BreadcrumbList"`) {
		t.Error("section crumbs")
	}
	if b := get(s, "/riftwise/team/small-team").Body.String(); strings.Contains(b, "BreadcrumbList") {
		t.Error("crumbs on a noindex page")
	}
}

func get(s *store, path string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodGet, path, nil)
	if strings.Contains(path, "sitemap") {
		s.sitemap(w, r)
	} else {
		s.serve(w, r)
	}
	return w
}

func TestPageGetsItsOwnTags(t *testing.T) {
	s := testSite(t)
	w := get(s, "/riftwise/team/t1")
	body := w.Body.String()
	if w.Code != 200 {
		t.Fatalf("status %d", w.Code)
	}
	for _, want := range []string{
		"<title>T1 – stats | RiftWise</title>",
		`<meta name="description" content="T1: 1,216-644 &amp; more &lt;b&gt;" />`,
		`<link rel="canonical" href="https://riftwise.gg/team/t1" />`,
		`<meta name="rw-stats" content="20261015000000" />`,
		`<meta property="og:image" content="https://riftwise.gg/og/team/t1.png" />`,
		`<meta name="twitter:card" content="summary_large_image" />`,
		`<meta name="twitter:title" content="T1 – stats | RiftWise" />`,
		`<script type="application/ld+json">{"@context":"https://schema.org","@type":"WebPage","about":{"@type":"SportsTeam","name":"T1","sport":"League of Legends esports"}`,
		`<div id="root"><h1 style="font:600 16px system-ui,sans-serif;color:#c8aa6e;margin:16px">T1 – stats</h1></div>`,
		`<noscript><main><p><strong>T1 – stats | RiftWise</strong></p>`,
		`<a href="/player/faker">Faker</a>`,
		`<meta property="og:title" content="T1 – stats | RiftWise" />`,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("missing %q in\n%s", want, body)
		}
	}
	if strings.Contains(body, "live scores") || strings.Contains(body, "noindex") {
		t.Error("old description or noindex left in")
	}
	if strings.Count(body, `rel="canonical"`) != 1 || strings.Contains(body, "Site-wide") || strings.Contains(body, `{"site":1}`) || strings.Contains(body, "site-wide") {
		t.Error("the site-wide canonical / og / JSON-LD / noscript of index.html left in")
	}
}

func TestThinPageIsNoindex(t *testing.T) {
	if !strings.Contains(get(testSite(t), "/riftwise/team/small-team").Body.String(), `content="noindex"`) {
		t.Error("expected noindex")
	}
}

// The web build's index.html holds the home page's heading in #root (vite.config.ts): a page gets its own instead.
func TestHomeHeadingMakesWayForThePagesOwn(t *testing.T) {
	s := testSite(t)
	home := strings.Replace(indexHTML, `<div id="root"></div>`, `<div id="root"><h1 style="font:600 16px system-ui,sans-serif;color:#c8aa6e;margin:16px">Home heading</h1></div>`, 1)
	if err := os.WriteFile(filepath.Join(s.site, "index.html"), []byte(home), 0o644); err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	s.checked, s.indexMod = time.Time{}, time.Time{}
	s.mu.Unlock()
	body := get(s, "/riftwise/team/t1").Body.String()
	if !strings.Contains(body, `<div id="root"><h1 style="font:600 16px system-ui,sans-serif;color:#c8aa6e;margin:16px">T1 – stats</h1></div><noscript>`) ||
		strings.Contains(body, "Home heading") || strings.Count(body, "<h1") != 1 {
		t.Errorf("expected only the page's own heading in\n%s", body)
	}
}

func TestUnknownAndOldNames(t *testing.T) {
	s := testSite(t)
	if w := get(s, "/riftwise/player/nobody"); w.Code != 404 || !strings.Contains(w.Body.String(), `<div id="root">`) {
		t.Errorf("unknown player: %d", w.Code)
	}
	w := get(s, "/riftwise/team/sk-telecom-t1")
	if w.Code != 301 || w.Header().Get("Location") != "/team/t1" {
		t.Errorf("old team name: %d %q", w.Code, w.Header().Get("Location"))
	}
	w = get(s, "/riftwise/league/worlds")
	if w.Code != 301 || w.Header().Get("Location") != "/league/world-championship" {
		t.Errorf("league short name: %d %q", w.Code, w.Header().Get("Location"))
	}
	if w := get(s, "/riftwise/zh-cn/league/worlds"); w.Code != 301 || w.Header().Get("Location") != "/zh-cn/league/world-championship" {
		t.Errorf("localized league short name: %d %q", w.Code, w.Header().Get("Location"))
	}
	if w := get(s, "/riftwise/event/worlds-2025"); w.Code != 301 || w.Header().Get("Location") != "/tournament/worlds-2025" {
		t.Errorf("legacy event path: %d %q", w.Code, w.Header().Get("Location"))
	}
	if w := get(s, "/riftwise/compare?a=t1&b=geng"); w.Code != 301 || w.Header().Get("Location") != "/stats/compare?teams=t1,geng" {
		t.Errorf("legacy compare path: %d %q", w.Code, w.Header().Get("Location"))
	}
	if w := get(s, "/riftwise/tournament/world-championship-2016"); w.Code != 301 || w.Header().Get("Location") != "/tournament/worlds-2016" {
		t.Errorf("event alias: %d %q", w.Code, w.Header().Get("Location"))
	}
	if w := get(s, "/riftwise/tournament/worlds-2013"); w.Code != 301 || w.Header().Get("Location") != "/tournament/worlds-season-3" {
		t.Errorf("early worlds alias: %d %q", w.Code, w.Header().Get("Location"))
	}
	if w := get(s, "/riftwise/player/thebausffs"); w.Code != 301 || w.Header().Get("Location") != "/player/baus" {
		t.Errorf("player alias: %d %q", w.Code, w.Header().Get("Location"))
	}
	if w := get(s, "/riftwise/stats/tournaments/2019"); w.Code != 200 || !strings.Contains(w.Body.String(), "in 2019") {
		t.Errorf("tournaments of a year: %d", w.Code)
	}
	if w := get(s, "/riftwise/stats/worlds"); w.Code != 200 || !strings.Contains(w.Body.String(), "Worlds hub") {
		t.Errorf("worlds page: %d", w.Code)
	}
	if w := get(s, "/riftwise/stats/worlds/2024"); w.Code != 200 || !strings.Contains(w.Body.String(), "LoL Worlds 2024") {
		t.Errorf("worlds of a year: %d", w.Code)
	}
	if w := get(s, "/riftwise/stats/worlds/all"); w.Code != 200 || !strings.Contains(w.Body.String(), "every year") {
		t.Errorf("worlds every year: %d", w.Code)
	}
	if w := get(s, "/riftwise/stats/msi/2024"); w.Code != 200 || !strings.Contains(w.Body.String(), "LoL MSI 2024") {
		t.Errorf("msi of a year: %d", w.Code)
	}
	if w := get(s, "/riftwise/stats/first-stand"); w.Code != 200 || !strings.Contains(w.Body.String(), "First Stand hub") {
		t.Errorf("first stand: %d", w.Code)
	}
	if w := get(s, "/riftwise/stats/tournaments/all"); w.Code != 404 {
		t.Errorf("tournaments with all: %d", w.Code)
	}
	if w := get(s, "/riftwise/stats/worlds/next"); w.Code != 404 {
		t.Errorf("worlds with a word for a year: %d", w.Code)
	}
	if w := get(s, "/riftwise/league/lck"); w.Code != 200 || !strings.Contains(w.Body.String(), "<title>LCK – every season | RiftWise</title>") {
		t.Errorf("league page: %d", w.Code)
	}
	if w := get(s, "/riftwise/league/lck/2025"); w.Code != 200 || !strings.Contains(w.Body.String(), "<title>LCK 2025 season | RiftWise</title>") || !strings.Contains(w.Body.String(), "noindex") {
		t.Errorf("league season page: %d", w.Code)
	}
	if w := get(s, "/riftwise/league/worlds/2024"); w.Code != 301 || w.Header().Get("Location") != "/league/world-championship/2024" {
		t.Errorf("league short name with season: %d %q", w.Code, w.Header().Get("Location"))
	}
	if w := get(s, "/riftwise/league/lck/20x5"); w.Code != 404 {
		t.Errorf("league with a bad season: %d", w.Code)
	}
	if w := get(s, "/riftwise/about"); w.Code != 200 || !strings.Contains(w.Body.String(), "Dr. Monocle") {
		t.Errorf("about: %d", w.Code)
	}
	if w := get(s, "/riftwise/og/team/t1.png"); w.Code != 200 || w.Header().Get("Content-Type") != "image/png" || w.Body.Len() < 2000 {
		t.Errorf("og picture: %d %s %d bytes", w.Code, w.Header().Get("Content-Type"), w.Body.Len())
	}
	if w := get(s, "/riftwise/og/team/nobody.png"); w.Code != 404 {
		t.Errorf("og picture of an unknown team: %d", w.Code)
	}
	if w := get(s, "/riftwise/og/stats/records.png"); w.Code != 200 {
		t.Errorf("og picture of a section: %d", w.Code)
	}
	if w := get(s, "/riftwise/overlay"); w.Code != 200 || !strings.Contains(w.Body.String(), "noindex") {
		t.Errorf("overlay page: %d", w.Code)
	}
	if w := get(s, "/riftwise/embed"); w.Code != 200 || !strings.Contains(w.Body.String(), "noindex") {
		t.Errorf("embed page: %d", w.Code)
	}
	if w := get(s, "/riftwise/stats/synergy"); w.Code != 200 || !strings.Contains(w.Body.String(), "duo synergies") {
		t.Errorf("synergy page: %d", w.Code)
	}
	if w := get(s, "/riftwise/synergy?pair=mid-jg"); w.Code != 301 || w.Header().Get("Location") != "/stats/synergy?pair=mid-jg" {
		t.Errorf("synergy redirect: %d %q", w.Code, w.Header().Get("Location"))
	}
	if w := get(s, "/riftwise/stats/best"); w.Code != 200 || !strings.Contains(w.Body.String(), "best pro LoL games") {
		t.Errorf("best games: %d", w.Code)
	}
	if w := get(s, "/riftwise/stats/patches"); w.Code != 200 || !strings.Contains(w.Body.String(), "every patch") {
		t.Errorf("patches section: %d", w.Code)
	}
	if w := get(s, "/riftwise/stats/data"); w.Code != 200 || !strings.Contains(w.Body.String(), "CSV") {
		t.Errorf("data section: %d", w.Code)
	}
	if w := get(s, "/riftwise/stats/nope"); w.Code != 404 {
		t.Errorf("unknown section: %d", w.Code)
	}
}

// Worlds / MSI / First Stand pages carry the build's summary: title, description, the plain-HTML facts and schema.org data.
func TestIntlSummaries(t *testing.T) {
	s := testSite(t)
	body := get(s, "/riftwise/stats/worlds/2025").Body.String()
	for _, want := range []string{"<title>Worlds 2025: results | RiftWise</title>", "T1 won Worlds 2025.", "<h2>Final standings</h2>", `"SportsEvent"`} {
		if !strings.Contains(body, want) {
			t.Errorf("worlds 2025 page lacks %q", want)
		}
	}
	if strings.Contains(get(s, "/riftwise/stats/worlds/2024").Body.String(), "Final standings") {
		t.Error("a year without a summary got one")
	}
	if !strings.Contains(get(s, "/riftwise/sitemap-sections-1.xml").Body.String(), "<loc>https://riftwise.gg/stats/worlds/2025</loc>") {
		t.Error("worlds 2025 not in the sitemap")
	}
}

func TestSitemaps(t *testing.T) {
	s := testSite(t)
	idx := get(s, "/riftwise/sitemap.xml").Body.String()
	if !strings.Contains(idx, "<loc>https://riftwise.gg/sitemap-team-1.xml</loc>") || !strings.Contains(idx, "sitemap-game-1.xml") {
		t.Errorf("index: %s", idx)
	}
	teams := get(s, "/riftwise/sitemap-team-1.xml").Body.String()
	if !strings.Contains(teams, "<loc>https://riftwise.gg/team/t1</loc>") || strings.Contains(teams, "small-team") {
		t.Errorf("teams: %s", teams)
	}
	if !strings.Contains(get(s, "/riftwise/sitemap-sections-1.xml").Body.String(), "<loc>https://riftwise.gg/stats/records</loc>") {
		t.Error("sections sitemap")
	}
	if !strings.Contains(idx, "sitemap-league-1.xml") || !strings.Contains(get(s, "/riftwise/sitemap-league-1.xml").Body.String(), "<loc>https://riftwise.gg/league/lck</loc>") {
		t.Error("league sitemap")
	}
}

// A build from before league pages existed still loads (no league.tsv).
func TestOldBuildWithoutLeagues(t *testing.T) {
	s := testSite(t)
	os.Remove(filepath.Join(s.site, "stats", "20261015000000", "hub", "seo", "league.tsv"))
	s2 := &store{site: s.site, stats: s.stats}
	s2.refresh()
	if s2.version == "" {
		t.Fatal("build without league.tsv was rejected")
	}
	if w := get(s2, "/riftwise/team/t1"); w.Code != 200 {
		t.Errorf("team page: %d", w.Code)
	}
	if w := get(s2, "/riftwise/league/lck"); w.Code != 404 {
		t.Errorf("league page without data: %d", w.Code)
	}
}

// Titles fit in 65 characters: notes, then a generic tail, then the brand go first.
func TestFitTitle(t *testing.T) {
	cases := [][2]string{
		{"T1 – stats | RiftWise", "T1 – stats | RiftWise"},
		{"Worlds 2026: results, winner and stats – League of Legends World Championship | RiftWise", "Worlds 2026: results, winner and stats | RiftWise"},
		{"ACL eSports (Spanish Team) vs Guinea Pink Alpaca – Granada Gaming 23-24 Offline Qualifier Round 2 | RiftWise", "ACL eSports vs Guinea Pink Alpaca | RiftWise"},
		{"T1 vs Gen.G – Worlds 2025 Main Event Quarterfinals Day 3 of the knockout stage | RiftWise", "T1 vs Gen.G – Worlds 2025 Main Event Quarterfinals Day | RiftWise"},
		{"Northern League of Legends Championship 3rd Division – every season, champions and results | RiftWise", "Northern League of Legends Championship 3rd Division | RiftWise"},
		{"Granada Gaming 23-24 Offline Qualifier Round 2 Group Stage Day 1 Lower Bracket Finals | RiftWise", "Granada Gaming 23-24 Offline Qualifier Round 2 Group Stage Day 1…"},
	}
	for _, c := range cases {
		in, want := c[0], c[1]
		if got := fitTitle(in); got != want || utf8.RuneCountInString(got) > maxTitle {
			t.Errorf("fitTitle(%q) = %q (%d), want %q", in, got, utf8.RuneCountInString(got), want)
		}
	}
}

// IndexNow gets the pages a build added or changed (the sections after a restart).
func TestChangedPages(t *testing.T) {
	s := &store{}
	if got := s.changedPages(nil, nil); len(got) != len(sections) {
		t.Fatalf("first load: %d pages, want the %d sections", len(got), len(sections))
	}
	s.version = "1"
	s.pages = map[string]map[string]entry{"team": {"t1": {title: "T1", desc: "a", index: true}, "geng": {title: "Gen.G", desc: "b", index: true}}}
	next := map[string]map[string]entry{"team": {"t1": {title: "T1", desc: "a", index: true}, "geng": {title: "Gen.G", desc: "c", index: true}, "new": {title: "New", desc: "d", index: true}, "hidden": {title: "H", desc: "e"}}}
	got := s.changedPages(next, nil)
	if strings.Join(got, " ") != publicURL+"team/geng "+publicURL+"team/new" {
		t.Errorf("changed pages = %v", got)
	}
}

// Many cards drawn at once (crawlers do that) share the cached font faces without crashing.
func TestOgImageConcurrent(t *testing.T) {
	var wg sync.WaitGroup
	for i := 0; i < 24; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			if len(ogImage("team", "Team "+strconv.Itoa(i)+" with a long name to wrap over lines", "A description that also wraps onto a second line.")) == 0 {
				t.Errorf("card %d: no image", i)
			}
		}(i)
	}
	wg.Wait()
}

// riftwise.gg/<lang>/...: the page in that language, with hreflang links between every language's address.
func TestLanguagePages(t *testing.T) {
	s := testSite(t)
	b := get(s, "/riftwise/ko/player/faker").Body.String()
	for _, want := range []string{`<html lang="ko">`, "<title>Faker – 프로 통계, 챔피언, 커리어 | RiftWise</title>", `<link rel="canonical" href="https://riftwise.gg/ko/player/faker" />`,
		`hreflang="en" href="https://riftwise.gg/player/faker"`, `hreflang="pt-BR" href="https://riftwise.gg/pt-br/player/faker"`, `hreflang="x-default"`, `"inLanguage":"ko"`, `href="/ko/matches"`} {
		if !strings.Contains(b, want) {
			t.Errorf("ko player: no %q", want)
		}
	}
	if en := get(s, "/riftwise/player/faker").Body.String(); !strings.Contains(en, `hreflang="ko" href="https://riftwise.gg/ko/player/faker"`) || !strings.Contains(en, `<html lang="en">`) {
		t.Error("the English page has no link to the Korean one")
	}
	if b := get(s, "/riftwise/ja/stats/rankings").Body.String(); !strings.Contains(b, "<title>") || strings.Contains(b, "<title>Power") {
		t.Errorf("ja rankings title: %s", b[:300])
	}
	if w := get(s, "/riftwise/de/"); w.Code != 200 || !strings.Contains(w.Body.String(), "Liveergebnisse") {
		t.Errorf("de home %d", w.Code)
	}
	if b := get(s, "/riftwise/fr/schedule/worlds").Body.String(); !strings.Contains(b, "<title>Worlds – Calendrier LoL Esports") {
		t.Errorf("fr worlds schedule: %s", b[:400])
	}
	if w := get(s, "/riftwise/xx/player/faker"); w.Code != http.StatusNotFound {
		t.Errorf("unknown language prefix: %d", w.Code)
	}
	if b := get(s, "/riftwise/ko/team/small-team").Body.String(); strings.Contains(b, "hreflang") {
		t.Error("hreflang on a noindex page")
	}
}

// A bigger page's summary (the build's 5th column) sits under the heading, escaped, on the English page only.
func TestPageSummary(t *testing.T) {
	s := testSite(t)
	b := get(s, "/riftwise/team/big-team").Body.String()
	root := b[strings.Index(b, `<div id="root">`):]
	root = root[:strings.Index(root, "</div>")]
	if !strings.Contains(root, "Big has played 1,860 &lt;pro&gt; games.</p>") || !strings.Contains(root, "<h1") {
		t.Errorf("root: %s", root)
	}
	if b := get(s, "/riftwise/ko/team/big-team").Body.String(); strings.Contains(b, "1,860") {
		t.Error("English summary on the Korean page")
	}
	if b := get(s, "/riftwise/team/small-team").Body.String(); strings.Contains(b, "margin:0 16px 16px") {
		t.Error("a summary where the build wrote none")
	}
}

// A league the build has a page for but no games of: served (noindex), not a 404; made-up ones still 404.
func TestBareLeague(t *testing.T) {
	s := testSite(t)
	w := get(s, "/riftwise/league/tiny-league")
	if b := w.Body.String(); w.Code != 200 || !strings.Contains(b, "<title>Tiny League – tournaments | RiftWise</title>") || !strings.Contains(b, "noindex") || !strings.Contains(b, "2 tournaments") {
		t.Errorf("bare league: %d %s", w.Code, b)
	}
	if w := get(s, "/riftwise/league/tiny-league/2022"); w.Code != 200 || !strings.Contains(w.Body.String(), "Tiny League 2022 season") {
		t.Errorf("bare league season: %d", w.Code)
	}
	for _, p := range []string{"/riftwise/league/no-such-league", "/riftwise/league/..", "/riftwise/league/tiny-league.json"} {
		if w := get(s, p); w.Code != 404 {
			t.Errorf("%s: %d", p, w.Code)
		}
	}
	if b := get(s, "/riftwise/sitemap-league-1.xml").Body.String(); strings.Contains(b, "tiny-league") {
		t.Error("bare league in the sitemap")
	}
}

// riftwise.gg/feed.xml: every result, or one team's / one league's (Riot's code, slug or league name).
func TestFeedFilter(t *testing.T) {
	s := testSite(t)
	feed := func(q string) string {
		w := httptest.NewRecorder()
		s.serveFeed(w, httptest.NewRequest(http.MethodGet, "/riftwise/feed.xml"+q, nil))
		return w.Body.String()
	}
	if b := feed(""); !strings.Contains(b, "T1 1–0 Dplus KIA") || !strings.Contains(b, "<title>RiftWise: LoL esports results</title>") {
		t.Errorf("whole feed: %s", b)
	}
	// the build's weekly recap: one item in the whole feed, named after its week
	os.WriteFile(filepath.Join(s.stats, "20261015000000", "hub", "weekly.json"), []byte(`{"from": "2026-10-21", "to": "2026-10-27", "series": 12, "games": 30,
		"upsets": [{"w": "MKOI", "l": "T1", "s": "1-0", "p": 0.24}], "best": [{"a": "GEN", "b": "BLG", "r": 88.4}]}`), 0o644)
	if b := feed(""); !strings.Contains(b, "<title>The week in pro LoL: 2026-10-21 to 2026-10-27</title>") || !strings.Contains(b, "riftwise-weekly-2026-10-26</guid>") ||
		!strings.Contains(b, "Biggest upset: MKOI beat T1 1-0 (24% before game 1).") || strings.Count(b, "<item>") < 2 {
		t.Errorf("weekly item: %s", b)
	}
	if b := feed("?teams=T1"); strings.Contains(b, "The week in pro LoL") {
		t.Error("weekly item in a team's feed")
	}
	if b := feed("?teams=T1"); !strings.Contains(b, "T1 1–0 Dplus KIA") || !strings.Contains(b, "<title>RiftWise: T1 results</title>") || !strings.Contains(b, "feed.xml?teams=T1") {
		t.Errorf("teams=T1: %s", b)
	}
	// a team page asks by the team's name: no case, spaces or punctuation needed to match
	if b := feed("?teams=dplus-kia"); !strings.Contains(b, "T1 1–0 Dplus KIA") {
		t.Errorf("teams by name: %s", b)
	}
	if b := feed("?teams=Gen.G"); strings.Contains(b, "<item>") {
		t.Errorf("Gen.G has no finished match: %s", b)
	}
	if b := feed("?leagues=LCK"); strings.Contains(b, "<item>") || !strings.Contains(b, "<title>RiftWise: LCK results</title>") {
		t.Errorf("leagues=LCK (nothing finished): %s", b)
	}
	if b := feed("?leagues=worlds"); !strings.Contains(b, "Dplus KIA") {
		t.Errorf("leagues=worlds: %s", b)
	}
}

// The daily card draws finished matches too (Final and the winner), without failing on any mix of rows.
func TestTodayCardFinal(t *testing.T) {
	rows := []todayRow{
		{left: "T1", right: "DK", mid: "Worlds · Final 1–0", pa: 0.62, done: true, leftWon: true},
		{left: "GEN", right: "G2", mid: "Worlds · 13:00 UTC · Bo3", pa: 0.7},
		{left: "HLE", right: "KT", mid: "LCK · Final 1–2", pa: -1, done: true},
	}
	if b := ogToday("Today's pro matches: our chances", "", rows); len(b) < 2000 {
		t.Errorf("card: %d bytes", len(b))
	}
}

// riftwise.gg/calendar.ics: a calendar of the chosen teams' and leagues' matches.
func TestCalendar(t *testing.T) {
	testSite(t)
	w := httptest.NewRecorder()
	serveCalendar(w, httptest.NewRequest(http.MethodGet, "/riftwise/calendar.ics?teams=gen", nil))
	b := w.Body.String()
	if ct := w.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/calendar") {
		t.Errorf("content type %q", ct)
	}
	if !strings.Contains(b, "BEGIN:VCALENDAR\r\n") || !strings.Contains(b, "SUMMARY:Gen.G vs G2 Esports (Bo3) – Worlds · Swiss") || strings.Contains(b, "KT Rolster") || strings.Contains(b, "Dplus") {
		t.Errorf("teams=gen: %s", b)
	}
	if !strings.Contains(b, "DTSTART:20261025T130000Z") || !strings.Contains(b, "DTEND:20261025T160000Z") {
		t.Errorf("times: %s", b)
	}
	w = httptest.NewRecorder()
	serveCalendar(w, httptest.NewRequest(http.MethodGet, "/riftwise/calendar.ics?leagues=lck", nil))
	if b := w.Body.String(); !strings.Contains(b, "Hanwha Life Esports vs KT Rolster") || strings.Contains(b, "Gen.G") {
		t.Errorf("leagues=lck: %s", b)
	}
	for _, line := range strings.Split(w.Body.String(), "\r\n") {
		if len(line) > 75 {
			t.Errorf("line longer than 75 octets: %q", line)
		}
	}
}

// Trailing markdown punctuation from AI/chat links redirects cleanly; /match/riot-<id> serves a 200 noindex page
// and OpenGraph card instead of a 404.
func TestRiotMatchAndMarkdownRedirect(t *testing.T) {
	s := testSite(t)
	if w := get(s, "/riftwise/**?utm_source=chatgpt.com"); w.Code != http.StatusMovedPermanently || w.Header().Get("Location") != "/?utm_source=chatgpt.com" {
		t.Errorf("markdown root redirect: %d %q", w.Code, w.Header().Get("Location"))
	}
	if w := get(s, "/riftwise/team/t1)"); w.Code != http.StatusMovedPermanently || w.Header().Get("Location") != "/team/t1" {
		t.Errorf("markdown path redirect: %d %q", w.Code, w.Header().Get("Location"))
	}
	for _, c := range [][2]string{
		{"/riftwise/player/faker/null", "/player/faker"},
		{"/riftwise/zh-tw/player/faker/null", "/zh-tw/player/faker"},
		{"/riftwise/zh-tw/team/null", "/zh-tw/"},
		{"/riftwise/team/undefined", "/"},
		{"/riftwise/stats/download?year=2018", "/stats/data?year=2018"},
		{"/riftwise/stats/data/download", "/stats/data"},
		{"/riftwise/stats/data/2018", "/stats/data?year=2018"},
		{"/riftwise/match/worlds-2025-finals-1/5", "/match/worlds-2025-finals-1?g=5"},
		{"/riftwise/match/worlds-2025-scoreboards-1", "/match/worlds-2025-finals-1"},
		{"/riftwise/match/worlds-2025-finals-5", "/match/worlds-2025-finals-1?g=5"},
		{"/riftwise/match/msi-2024-finals-5", "/match/msi-2024-main-event-finals-1?g=5"},
		{"/riftwise/match/t1-vs-kt-worlds-2025-finals-1", "/match/worlds-2025-finals-1"},
		{"/riftwise/match/bilibili-gaming-vs-t1-worlds-2026-semifinals-2", "/tournament/worlds-2026"},
		{"/riftwise/team/t1-772a4", "/team/t1"},
		{"/riftwise/team/t1-2013-2013", "/team/t1"},
		{"/riftwise/player/faker-f8c97", "/player/faker"},
		{"/riftwise/player/faker/tournament-NA+LCS+2013", "/player/faker"},
		{"/riftwise/player/faker/data", "/player/faker"},
	} {
		if w := get(s, c[0]); w.Code != http.StatusMovedPermanently || w.Header().Get("Location") != c[1] {
			t.Errorf("%s -> %d %q, want 301 %q", c[0], w.Code, w.Header().Get("Location"), c[1])
		}
	}
	w := get(s, "/riftwise/match/riot-113")
	if b := w.Body.String(); w.Code != 200 || !strings.Contains(b, "T1 vs Dplus KIA – Worlds | RiftWise") || !strings.Contains(b, `content="noindex"`) || !strings.Contains(b, "og/match/riot-113.png") {
		t.Errorf("riot-113: %d %s", w.Code, b)
	}
	if w := get(s, "/riftwise/match/riot-999999999"); w.Code != 200 || !strings.Contains(w.Body.String(), "Pro LoL match") || !strings.Contains(w.Body.String(), `content="noindex"`) {
		t.Errorf("riot-999999999: %d %s", w.Code, w.Body.String())
	}
	og := httptest.NewRecorder()
	s.serveOG(og, httptest.NewRequest(http.MethodGet, "/riftwise/og/match/riot-113.png", nil))
	if og.Code != 200 || og.Header().Get("Content-Type") != "image/png" || og.Body.Len() < 1000 {
		t.Errorf("og/match/riot-113.png: %d %s (%d bytes)", og.Code, og.Header().Get("Content-Type"), og.Body.Len())
	}
}

func TestTeamAliasesAndQueryNoindex(t *testing.T) {
	s := testSite(t)
	for _, c := range [][2]string{
		{"/riftwise/team/geng-esports", "/team/geng"},
		{"/riftwise/team/lyon-gaming", "/team/lyon"},
		{"/riftwise/team/movistar-koi-2018-2024", "/team/movistar-koi-2017-2024"},
		{"/riftwise/team/bds", "/team/shifters"},
		{"/riftwise/team/kz", "/team/kiwoom-drx"},
		{"/riftwise/league/eulcs", "/league/europe-league-championship-series"},
		{"/riftwise/league/nalcs", "/league/north-america-league-championship-series"},
	} {
		if w := get(s, c[0]); w.Code != http.StatusMovedPermanently || w.Header().Get("Location") != c[1] {
			t.Errorf("%s -> %d %q, want 301 %q", c[0], w.Code, w.Header().Get("Location"), c[1])
		}
	}
	if w := get(s, "/riftwise/stats/finder"); w.Code != 200 || strings.Contains(w.Body.String(), `content="noindex"`) || !strings.Contains(w.Body.String(), "hreflang") {
		t.Errorf("queryless stats/finder should be indexed: %d", w.Code)
	}
	for _, p := range []string{"/riftwise/stats/finder?champ=ahri", "/riftwise/team/t1?tab=players"} {
		w := get(s, p)
		b := w.Body.String()
		if w.Code != 200 || !strings.Contains(b, `content="noindex"`) || strings.Contains(b, "hreflang") {
			t.Errorf("%s should be noindex without hreflang: %d", p, w.Code)
		}
	}
	if w := get(s, "/riftwise/stats/pickem"); w.Code != 200 || !strings.Contains(w.Body.String(), "Pro LoL Pick'Em and friends leagues") {
		t.Errorf("stats/pickem: %d %s", w.Code, w.Body.String())
	}
	if w := get(s, "/riftwise/pickem?group=ABC234"); w.Code != http.StatusMovedPermanently || w.Header().Get("Location") != "/stats/pickem?group=ABC234" {
		t.Errorf("/pickem redirect: %d %q", w.Code, w.Header().Get("Location"))
	}
}

func TestEdgeCacheHeaders(t *testing.T) {
	s := testSite(t)
	okResp := get(s, "/riftwise/player/faker")
	if okResp.Code != http.StatusOK {
		t.Fatalf("player/faker status %d", okResp.Code)
	}
	if got := okResp.Header().Get("Cache-Control"); got != "no-cache" {
		t.Errorf("200 Cache-Control = %q, want no-cache", got)
	}
	if got := okResp.Header().Get("CDN-Cache-Control"); got != "public, max-age=3600, stale-while-revalidate=7200" {
		t.Errorf("200 CDN-Cache-Control = %q, want public, max-age=3600, stale-while-revalidate=7200", got)
	}
	notFound := get(s, "/riftwise/player/nobody-here-999")
	if notFound.Code != http.StatusNotFound {
		t.Fatalf("missing player status %d", notFound.Code)
	}
	if cdn := notFound.Header().Get("CDN-Cache-Control"); strings.Contains(cdn, "public") {
		t.Errorf("404 emitted public CDN-Cache-Control: %q", cdn)
	}
	st := httptest.NewRecorder()
	s.serveStatusJSON(st, httptest.NewRequest(http.MethodGet, "/riftwise/status.json", nil))
	if cdn := st.Header().Get("CDN-Cache-Control"); strings.Contains(cdn, "public") {
		t.Errorf("status.json emitted public CDN-Cache-Control: %q", cdn)
	}
}


