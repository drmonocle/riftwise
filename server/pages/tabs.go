package main

// The app's other tabs as pages of their own (riftwise.gg/schedule, /schedule/<league>, /results, /stream,
// /watchlist, /news, /settings), so they can be linked, bookmarked and found in search. The schedule and results
// pages carry the matches themselves in plain HTML and schema.org SportsEvents, from the schedule the push
// service keeps (one Riot request a minute for everyone, -schedule).
//
// Also the breadcrumbs (schema.org BreadcrumbList) of every stats page.

import (
	"encoding/json"
	"html"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// scheduleURL: the push service's copy of Riot's schedule (server/push, /api/push/schedule)
var scheduleURL = "http://127.0.0.1:8092/riftwise/api/push/schedule"

type tabInfo struct {
	title, desc, name string
	index             bool
}

var tabPages = map[string]tabInfo{
	"matches":   {"LoL esports live scores and today's pro matches | RiftWise", "Live scores and today's professional League of Legends matches (Worlds, MSI, LCK, LPL, LEC, LTA and more), with each side's chance, head-to-head records, match prep and where to watch.", "Matches", true},
	"schedule":  {"LoL esports schedule: today's and upcoming pro matches | RiftWise", "Every upcoming professional League of Legends match (Worlds, MSI, LCK, LPL, LEC, LTA and more) in your time zone, with head-to-head records, match prep and calendar reminders.", "Schedule", true},
	"results":   {"LoL esports results: the latest pro match scores | RiftWise", "The latest professional League of Legends results (Worlds, MSI, LCK, LPL, LEC, LTA and more), with every game's draft and stats a click away.", "Results", true},
	"stream":    {"LoL Worlds 24/7: classic pro games streaming nonstop | RiftWise", "A 24/7 stream of classic League of Legends World Championship and MSI games, with what's on now and next.", "24/7 Stream", true},
	"news":      {"LoL esports news sources | RiftWise", "Where to read League of Legends esports news: LoL Esports, regional outlets and roster-move trackers, in your language where there is one.", "News", true},
	"watchlist": {"Follow teams and players | RiftWise", "Follow your teams and players to see their next matches first.", "Watchlist", false},
	"settings":  {"Settings | RiftWise", "RiftWise settings: language, spoilers, alerts and sync.", "Settings", false},
}

type riotEvent struct {
	StartTime string `json:"startTime"`
	State     string `json:"state"`
	Type      string `json:"type"`
	BlockName string `json:"blockName"`
	League    struct {
		Name string `json:"name"`
		Slug string `json:"slug"`
	} `json:"league"`
	Match struct {
		ID    string `json:"id"`
		Teams []struct {
			Name   string `json:"name"`
			Code   string `json:"code"`
			Result *struct {
				GameWins int `json:"gameWins"`
			} `json:"result"`
		} `json:"teams"`
		Strategy struct {
			Count int `json:"count"`
		} `json:"strategy"`
	} `json:"match"`
}

// schedCache: the schedule, asked for at most every two minutes; the last good copy stays when the push service
// doesn't answer.
var schedCache struct {
	mu     sync.Mutex
	at     time.Time
	events []riotEvent
}

func loadSchedule() []riotEvent {
	schedCache.mu.Lock()
	defer schedCache.mu.Unlock()
	if time.Since(schedCache.at) < 2*time.Minute {
		return schedCache.events
	}
	schedCache.at = time.Now()
	c := &http.Client{Timeout: 5 * time.Second}
	resp, err := c.Get(scheduleURL)
	if err != nil {
		return schedCache.events
	}
	defer resp.Body.Close()
	var body struct {
		Events []riotEvent `json:"events"`
	}
	if resp.StatusCode == http.StatusOK && json.NewDecoder(resp.Body).Decode(&body) == nil && len(body.Events) > 0 {
		evs := body.Events[:0]
		for _, e := range body.Events {
			if e.Type == "match" && len(e.Match.Teams) == 2 {
				evs = append(evs, e)
			}
		}
		schedCache.events = evs
	}
	return schedCache.events
}

// tabPage: the title, description and contents of a tab's page; ok false when the address isn't one.
func tabPage(parts []string) (info tabInfo, extra *intlPage, ok bool) {
	info, ok = tabPages[parts[0]]
	if !ok || len(parts) > 2 || (len(parts) == 2 && parts[0] != "schedule" && parts[0] != "results") {
		return info, nil, false
	}
	crumbs := [][2]string{{"RiftWise", publicURL}, {info.name, publicURL + parts[0]}}
	if parts[0] != "schedule" && parts[0] != "results" {
		if !info.index {
			return info, &intlPage{LD: []json.RawMessage{breadcrumbs(crumbs)}}, true
		}
		var h strings.Builder
		h.WriteString("<article><p>" + html.EscapeString(info.desc) + "</p>")
		if parts[0] == "matches" {
			var upcoming, completed []riotEvent
			for _, e := range loadSchedule() {
				if e.State == "completed" {
					completed = append(completed, e)
				} else {
					upcoming = append(upcoming, e)
				}
			}
			if len(upcoming) > 0 {
				sort.SliceStable(upcoming, func(i, j int) bool { return upcoming[i].StartTime < upcoming[j].StartTime })
				if len(upcoming) > 10 {
					upcoming = upcoming[:10]
				}
				h.WriteString("<h2>Today&#39;s and upcoming pro matches</h2><ul>")
				writeScheduleList(&h, upcoming, false)
				h.WriteString("</ul>")
			} else if len(completed) > 0 {
				sort.SliceStable(completed, func(i, j int) bool { return completed[i].StartTime > completed[j].StartTime })
				if len(completed) > 10 {
					completed = completed[:10]
				}
				h.WriteString("<h2>Latest completed pro matches</h2><ul>")
				writeScheduleList(&h, completed, true)
				h.WriteString("</ul>")
			}
		}
		h.WriteString(`<p><a href="` + publicPath + `schedule">Schedule</a> · <a href="` + publicPath + `results">Results</a> · <a href="` + publicPath + `stats/tournaments">Tournaments</a> · <a href="` + publicPath + `stats/rankings">Power rankings</a> · <a href="` + publicPath + `stats/worlds">Worlds hub</a></p></article>`)
		return info, &intlPage{Title: info.title, Desc: info.desc, HTML: h.String(), LD: []json.RawMessage{breadcrumbs(crumbs)}}, true
	}
	done := parts[0] == "results"
	league, leagueName := "", ""
	if len(parts) == 2 {
		league = strings.ToLower(parts[1])
	}
	allEvents := loadSchedule()
	var rows, fallbackDone []riotEvent
	for _, e := range allEvents {
		if league != "" && e.League.Slug != league {
			continue
		}
		if league != "" && leagueName == "" {
			leagueName = e.League.Name
		}
		if (e.State == "completed") == done {
			rows = append(rows, e)
		} else if !done && e.State == "completed" {
			fallbackDone = append(fallbackDone, e)
		}
	}
	if league != "" {
		if leagueName == "" {
			// a league with nothing on the schedule now: the page works (the app shows it), but isn't listed
			info.index = false
			leagueName = parts[1]
		} else if !done && len(rows) == 0 {
			// off-season league with only completed matches: avoid indexing an empty schedule page
			info.index = false
		}
		if done {
			info.title = leagueName + " results: latest scores | RiftWise"
			info.desc = "The latest " + leagueName + " League of Legends results, with every game's draft and stats a click away."
		} else {
			info.title = leagueName + " schedule: upcoming matches | RiftWise"
			info.desc = "Every upcoming " + leagueName + " League of Legends match in your time zone, with head-to-head records, match prep and calendar reminders."
		}
		crumbs = append(crumbs, [2]string{leagueName, publicURL + parts[0] + "/" + league})
	}
	sort.SliceStable(rows, func(i, j int) bool {
		if done {
			return rows[i].StartTime > rows[j].StartTime
		}
		return rows[i].StartTime < rows[j].StartTime
	})
	if len(rows) > 40 {
		rows = rows[:40]
	}
	var h strings.Builder
	head := map[bool]string{false: "Upcoming matches", true: "Latest results"}[done]
	if leagueName != "" {
		head = leagueName + ": " + strings.ToLower(head[:1]) + head[1:]
	}
	h.WriteString("<h2>" + html.EscapeString(head) + "</h2>")
	var events []map[string]any
	if len(rows) == 0 {
		if done {
			h.WriteString("<p>No recent completed matches are listed in this window.</p>")
		} else {
			if leagueName != "" {
				h.WriteString("<p>No upcoming " + html.EscapeString(leagueName) + " matches are scheduled right now.</p>")
			} else {
				h.WriteString("<p>No live or upcoming pro matches are in the current schedule window right now (off-season or between splits).</p>")
			}
			if len(fallbackDone) > 0 {
				sort.SliceStable(fallbackDone, func(i, j int) bool {
					return fallbackDone[i].StartTime > fallbackDone[j].StartTime
				})
				limit := 20
				if league != "" {
					limit = 15
				}
				if len(fallbackDone) > limit {
					fallbackDone = fallbackDone[:limit]
				}
				recentHead := "Latest completed pro matches"
				if leagueName != "" {
					recentHead = "Recent " + leagueName + " results"
				}
				h.WriteString("<h3>" + html.EscapeString(recentHead) + "</h3><ul>")
				writeScheduleList(&h, fallbackDone, true)
				h.WriteString("</ul>")
			}
		}
		if league != "" {
			h.WriteString(`<p><a href="` + publicPath + `results/` + html.EscapeString(league) + `">All recent ` + html.EscapeString(leagueName) + ` results</a> · <a href="` + publicPath + `stats/tournaments">All tournaments</a></p>`)
		} else {
			h.WriteString(`<p><a href="` + publicPath + `results">Latest results</a> · <a href="` + publicPath + `stats/tournaments">Tournaments</a> · <a href="` + publicPath + `stats/moves">Roster moves</a> · <a href="` + publicPath + `stats/rankings">Power rankings</a> · <a href="` + publicPath + `stats/pickem">Pick&#39;Em</a></p>`)
		}
	} else {
		h.WriteString("<ul>")
		writeScheduleList(&h, rows, done)
		for _, e := range rows {
			a, b := e.Match.Teams[0], e.Match.Teams[1]
			if !done && len(events) < 20 && a.Name != "TBD" && b.Name != "TBD" {
				status := "https://schema.org/EventScheduled"
				events = append(events, map[string]any{
					"@context": "https://schema.org", "@type": "SportsEvent", "name": a.Name + " vs " + b.Name + " – " + e.League.Name,
					"startDate": e.StartTime, "eventStatus": status, "sport": "League of Legends esports",
					"image":               publicURL + "og/home.png",
					"eventAttendanceMode": "https://schema.org/OnlineEventAttendanceMode",
					"location":            map[string]any{"@type": "VirtualLocation", "url": "https://lolesports.com/"},
					"organizer":           map[string]any{"@type": "Organization", "name": "Riot Games", "url": "https://www.riotgames.com/"},
					"competitor": []map[string]any{
						{"@type": "SportsTeam", "name": a.Name}, {"@type": "SportsTeam", "name": b.Name},
					},
					"performer": []map[string]any{
						{"@type": "SportsTeam", "name": a.Name}, {"@type": "SportsTeam", "name": b.Name},
					},
					"url": publicURL + parts[0] + map[bool]string{true: "/" + league, false: ""}[league != ""],
				})
			}
		}
		h.WriteString("</ul>")
	}
	ld := []json.RawMessage{breadcrumbs(crumbs)}
	for _, ev := range events {
		if b, err := json.Marshal(ev); err == nil {
			ld = append(ld, b)
		}
	}
	return info, &intlPage{Title: info.title, Desc: info.desc, HTML: h.String(), LD: ld}, true
}

func writeScheduleList(h *strings.Builder, rows []riotEvent, done bool) {
	for _, e := range rows {
		a, b := e.Match.Teams[0], e.Match.Teams[1]
		when := e.StartTime
		if t, err := time.Parse(time.RFC3339, e.StartTime); err == nil {
			when = t.UTC().Format("Jan 2, 15:04 UTC")
		}
		vs := a.Name + " vs " + b.Name
		if done && a.Result != nil && b.Result != nil {
			vs = a.Name + " " + strconv.Itoa(a.Result.GameWins) + "–" + strconv.Itoa(b.Result.GameWins) + " " + b.Name
		}
		stage := e.League.Name
		if e.BlockName != "" {
			stage += " · " + e.BlockName
		}
		bo := ""
		if n := e.Match.Strategy.Count; n > 1 {
			bo = " (Bo" + strconv.Itoa(n) + ")"
		}
		h.WriteString(`<li><time datetime="` + html.EscapeString(e.StartTime) + `">` + html.EscapeString(when) + "</time> · " +
			html.EscapeString(stage) + ": " + html.EscapeString(vs+bo) + "</li>")
	}
}

// scheduleLeagues: the leagues with upcoming or live matches (their /schedule/<league> pages go in the sitemap)
func scheduleLeagues() []string {
	seen := map[string]bool{}
	var out []string
	for _, e := range loadSchedule() {
		if e.State != "completed" && e.League.Slug != "" && !seen[e.League.Slug] {
			seen[e.League.Slug] = true
			out = append(out, e.League.Slug)
		}
	}
	sort.Strings(out)
	return out
}

var reRiotMatch = regexp.MustCompile(`^riot-[0-9]{1,30}$`)

// riotMatchEntry: a match page made from Riot's live feed (/match/riot-<id>, RiotMatch.tsx) before the nightly stats
// build gives the series its permanent page. Served as 200 (noindex) so shared links work and show a preview card.
func riotMatchEntry(slug string) (entry, bool) {
	if !reRiotMatch.MatchString(slug) {
		return entry{}, false
	}
	id := strings.TrimPrefix(slug, "riot-")
	for _, e := range loadSchedule() {
		if e.Match.ID != id || len(e.Match.Teams) < 2 {
			continue
		}
		a, b := e.Match.Teams[0], e.Match.Teams[1]
		vs := a.Name + " vs " + b.Name
		stage := e.League.Name
		if e.BlockName != "" {
			stage += " · " + e.BlockName
		}
		return entry{
			title: vs + " – " + e.League.Name + brand,
			desc:  vs + " (" + stage + "): live and recent game stats, drafts, gold and damage on RiftWise.",
			index: false,
		}, true
	}
	return entry{
		title: "Pro LoL match – live and recent stats" + brand,
		desc:  "Live and recent professional League of Legends match stats, drafts, gold and damage on RiftWise.",
		index: false,
	}, true
}

// breadcrumbs: a schema.org BreadcrumbList of (name, address) pairs.
func breadcrumbs(items [][2]string) json.RawMessage {
	list := make([]map[string]any, 0, len(items))
	for i, it := range items {
		list = append(list, map[string]any{"@type": "ListItem", "position": i + 1, "name": it[0], "item": it[1]})
	}
	b, _ := json.Marshal(map[string]any{"@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": list})
	return b
}

func canonicalBase(canonical string) string {
	rest := strings.TrimPrefix(canonical, publicURL)
	if seg, _, _ := splitLang(rest); seg != "" {
		return publicURL + seg + "/"
	}
	return publicURL
}

// entityCrumbs: where a team, player, tournament, match, champion or league page sits under the site's home.
func entityCrumbs(kind, title, canonical string) json.RawMessage {
	name := strings.TrimSuffix(title, brand)
	if i := strings.Index(name, " – "); i > 0 {
		name = name[:i]
	}
	base := canonicalBase(canonical)
	items := [][2]string{{"RiftWise", base}}
	switch kind {
	case "event", "game":
		items = append(items, [2]string{"Tournaments", base + "stats/tournaments"})
	case "league":
		items = append(items, [2]string{"Leagues", base + "stats/leagues"})
	case "champ":
		items = append(items, [2]string{"Champions", base + "stats/champions"})
	case "team":
		items = append(items, [2]string{"Teams", base + "stats/teams"})
	case "player":
		items = append(items, [2]string{"Players", base + "stats/players"})
	}
	return breadcrumbs(append(items, [2]string{name, canonical}))
}

// tabNames: a page tab's name in the crumbs (/team/t1/matches -> "Matches")
var tabNames = map[string]string{"stats": "Stats", "matches": "Matches", "history": "History", "champions": "Champions", "career": "Career", "teams": "Teams"}

// entityTabCrumbs: one tab of a team's, player's or tournament's page, under the page itself.
func entityTabCrumbs(kind, name, page, tab, canonical string) json.RawMessage {
	var crumbs struct {
		Items []struct {
			Name string `json:"name"`
			Item string `json:"item"`
		} `json:"itemListElement"`
	}
	json.Unmarshal(entityCrumbs(kind, name+brand, page), &crumbs)
	items := make([][2]string, 0, len(crumbs.Items)+1)
	for _, it := range crumbs.Items {
		items = append(items, [2]string{it.Name, it.Item})
	}
	return breadcrumbs(append(items, [2]string{tabNames[tab], canonical}))
}
