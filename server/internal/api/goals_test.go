package api

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"testing"
	"time"

	treehubv1 "github.com/peterxcli/treehub/server/gen/go/treehub/v1"
)

func TestGoals(t *testing.T) {
	e := newTestEnv(t, Config{})
	token := e.session("octocat", 1)
	other := e.session("hubot", 2)
	e.now = time.Date(2026, 12, 18, 10, 0, 0, 0, time.UTC)

	// The goals as a browser reads them: the version, the plan, then the progress and when it was read
	told := func(g *treehubv1.Goals) string {
		return fmt.Sprintf("v%d %s | %s at %s", g.Version, g.GetPlan(), g.GetProgress(), g.GetCheckedAt())
	}
	goals := func(method, path, token, body string) string {
		t.Helper()
		return told(decode[treehubv1.Goals](t, e.do(method, path, token, body), http.StatusOK))
	}
	get := func(token string) string {
		t.Helper()
		return goals("GET", "/api/goals", token, "")
	}
	plan := func(title string) string {
		return jsonBody(t, &treehubv1.PutGoalsRequest{Plan: fmt.Sprintf(`{"title":%q}`, title)})
	}
	progress := func(merged int, at string) string {
		return jsonBody(t, &treehubv1.SaveGoalsProgressRequest{Progress: fmt.Sprintf(`{"merged":%d}`, merged), CheckedAt: at})
	}
	want := func(got, want string) {
		t.Helper()
		if got != want {
			t.Fatalf("got  %s\nwant %s", got, want)
		}
	}
	conflict := func(path, body string) {
		t.Helper()
		wantError(t, e.do("PUT", path, token, body), http.StatusConflict, "version_conflict")
	}

	// No plan yet: there is nothing to save progress of
	want(get(token), "v0  |  at ")
	want(goals("PUT", "/api/goals/progress", token, progress(1, "2026-12-18T09:00:00Z")), "v0  |  at ")

	// The first plan, then its changes, each made from the version before
	want(goals("PUT", "/api/goals?version=0", token, plan("First 90 days")), `v1 {"title":"First 90 days"} |  at `)
	conflict("/api/goals?version=0", plan("Another first plan"))
	want(goals("PUT", "/api/goals?version=1", token, plan("90 days")), `v2 {"title":"90 days"} |  at `)
	conflict("/api/goals?version=1", plan("Changed in another browser"))
	want(get(token), `v2 {"title":"90 days"} |  at `)
	want(get(other), "v0  |  at ")

	// What a browser read on GitHub doesn't count as a change, and an older read than the one saved changes nothing.
	// A browser whose clock is ahead read it now
	want(goals("PUT", "/api/goals/progress", token, progress(6, "2026-12-18T09:30:00Z")), `v2 {"title":"90 days"} | {"merged":6} at 2026-12-18T09:30:00.000Z`)
	want(goals("PUT", "/api/goals/progress", token, progress(5, "2026-12-18T09:00:00Z")), `v2 {"title":"90 days"} | {"merged":6} at 2026-12-18T09:30:00.000Z`)
	want(goals("PUT", "/api/goals/progress", token, progress(7, "2026-12-19T00:00:00Z")), `v2 {"title":"90 days"} | {"merged":7} at 2026-12-18T10:00:00.000Z`)
	// The progress stays when the plan changes
	want(goals("PUT", "/api/goals?version=2", token, plan("Q1")), `v3 {"title":"Q1"} | {"merged":7} at 2026-12-18T10:00:00.000Z`)

	for name, body := range map[string]string{
		"no plan":       `{}`,
		"not an object": `{"plan":"[]"}`,
		"not JSON":      `{"plan":"{"}`,
		"too long":      plan(strings.Repeat("a", maxGoalsPlan)),
	} {
		if res := e.do("PUT", "/api/goals?version=3", token, body); res.Code != http.StatusBadRequest {
			t.Errorf("plan, %s: got %d %s", name, res.Code, res.Body)
		}
	}
	if res := e.do("PUT", "/api/goals", token, plan("No version")); res.Code != http.StatusBadRequest {
		t.Errorf("no version: got %d %s", res.Code, res.Body)
	}
	for name, body := range map[string]string{
		"no progress":   `{"checked_at":"2026-12-18T09:00:00Z"}`,
		"not an object": `{"progress":"1","checked_at":"2026-12-18T09:00:00Z"}`,
		"no time":       `{"progress":"{}"}`,
		"too long":      jsonBody(t, &treehubv1.SaveGoalsProgressRequest{Progress: `{"a":"` + strings.Repeat("a", maxGoalsProgress) + `"}`, CheckedAt: "2026-12-18T09:00:00Z"}),
	} {
		if res := e.do("PUT", "/api/goals/progress", token, body); res.Code != http.StatusBadRequest {
			t.Errorf("progress, %s: got %d %s", name, res.Code, res.Body)
		}
	}
	if res := e.do("GET", "/api/goals", "", ""); res.Code != http.StatusUnauthorized {
		t.Errorf("signed out: got %d", res.Code)
	}

	// Deleted, also twice: a change made from it is refused, and a new plan starts over
	wantOK(t, e.do("DELETE", "/api/goals", token, ""))
	wantOK(t, e.do("DELETE", "/api/goals", token, ""))
	want(get(token), "v0  |  at ")
	conflict("/api/goals?version=3", plan("Changed after it was deleted"))
	want(goals("PUT", "/api/goals?version=0", token, plan("Next 90 days")), `v1 {"title":"Next 90 days"} |  at `)

	// An account takes its goals with it
	wantOK(t, e.do("DELETE", "/api/me", token, ""))
	if n := e.count("SELECT COUNT(*) FROM goals"); n != 0 {
		t.Fatalf("%d rows left of a deleted account", n)
	}
}

func TestGoalIssues(t *testing.T) {
	e := newTestEnv(t, Config{})
	token := e.session("octocat", 1)
	other := e.session("hubot", 2)

	// The issues as a browser gets them: their version, each with its state, and until when each Jira was read
	told := func(g *treehubv1.Goals) string {
		issues := make([]string, 0, len(g.Issues))
		for _, it := range g.Issues {
			issues = append(issues, it.Key+" "+it.State)
		}
		return fmt.Sprintf("v%d %s read %s", g.IssuesVersion, strings.Join(issues, ", "), g.IssuesRead)
	}
	get := func(token string) string {
		t.Helper()
		return told(decode[treehubv1.Goals](t, e.do("GET", "/api/goals", token, ""), http.StatusOK))
	}
	issue := func(key, status string) *treehubv1.GoalIssue {
		return &treehubv1.GoalIssue{Key: key, State: fmt.Sprintf(`{"status":%q}`, status)}
	}
	pull := func(token string, version int32, read string, keys []string, items ...*treehubv1.GoalIssue) *httptest.ResponseRecorder {
		t.Helper()
		body := jsonBody(t, &treehubv1.SaveGoalIssuesRequest{Version: version, Read: read, Keys: keys, Items: items})
		return e.do("POST", "/api/goals/issues", token, body)
	}
	plan := func(version int, title string) *treehubv1.Goals {
		t.Helper()
		body := jsonBody(t, &treehubv1.PutGoalsRequest{Plan: fmt.Sprintf(`{"title":%q}`, title)})
		return decode[treehubv1.Goals](t, e.do("PUT", fmt.Sprintf("/api/goals?version=%d", version), token, body), http.StatusOK)
	}
	want := func(got, want string) {
		t.Helper()
		if got != want {
			t.Fatalf("got  %s\nwant %s", got, want)
		}
	}
	conflict := func(rec *httptest.ResponseRecorder) {
		t.Helper()
		wantError(t, rec, http.StatusConflict, "version_conflict")
	}
	two := []string{"HDDS-1", "RATIS-2"}
	// Until when Apache's Jira was read, on 2026-12-19
	apache := func(at string) string {
		return fmt.Sprintf(`{"":"2026-12-19T%s:00Z"}`, at)
	}

	// Without a plan, there are no issues to save
	conflict(pull(token, 0, apache("09:00"), two, issue("HDDS-1", "Open")))
	want(get(token), "v0  read ")
	plan(0, "First 90 days")
	want(get(token), "v0  read {}")

	// The first pull reads them all, the next ones what changed: without changes, only how far Jira was read
	wantOK(t, pull(token, 0, apache("09:00"), two, issue("RATIS-2", "Open"), issue("HDDS-1", "Open")))
	want(get(token), `v1 HDDS-1 {"status":"Open"}, RATIS-2 {"status":"Open"} read `+apache("09:00"))
	wantOK(t, pull(token, 1, apache("09:10"), two))
	want(get(token), `v2 HDDS-1 {"status":"Open"}, RATIS-2 {"status":"Open"} read `+apache("09:10"))
	// Another browser pulled from the same version meanwhile: nothing is saved of this one
	conflict(pull(token, 1, apache("09:20"), []string{"HDDS-1"}, issue("HDDS-1", "Resolved"), issue("HDDS-3", "Open")))
	want(get(token), `v2 HDDS-1 {"status":"Open"}, RATIS-2 {"status":"Open"} read `+apache("09:10"))

	// One changed, one is new, and the plan doesn't link to another anymore. One that the plan doesn't link to isn't kept
	wantOK(t, pull(token, 2, apache("09:30"), []string{"HDDS-1", "HDDS-3"}, issue("HDDS-1", "Resolved"), issue("HDDS-3", "Open"), issue("HDDS-4", "Open")))
	want(get(token), `v3 HDDS-1 {"status":"Resolved"}, HDDS-3 {"status":"Open"} read `+apache("09:30"))

	// An issue of Jira Cloud is under its site and its key, and each Jira is read until its own time. What a pull says
	// of them replaces what was saved, as it is: the version keeps the pulls of two browsers apart
	cloud := "example.atlassian.net/TEAM-12"
	both := `{"":"2026-12-19T09:30:00Z","example.atlassian.net":"2026-12-19T09:35:00.123+08:00"}`
	wantOK(t, pull(token, 3, both, []string{"HDDS-1", cloud, "HDDS-3"}, issue(cloud, "To Do")))
	want(get(token), `v4 HDDS-1 {"status":"Resolved"}, HDDS-3 {"status":"Open"}, example.atlassian.net/TEAM-12 {"status":"To Do"} read `+both)
	// The plan doesn't link to that site anymore
	wantOK(t, pull(token, 4, apache("09:00"), []string{"HDDS-1", "HDDS-3"}))
	want(get(token), `v5 HDDS-1 {"status":"Resolved"}, HDDS-3 {"status":"Open"} read `+apache("09:00"))

	// A change of the plan has its own version, and answers the issues too. Those of another user are their own
	changed := plan(1, "90 days")
	want(fmt.Sprintf("v%d %s", changed.Version, told(changed)), `v2 v5 HDDS-1 {"status":"Resolved"}, HDDS-3 {"status":"Open"} read `+apache("09:00"))
	conflict(pull(other, 5, apache("09:00"), two, issue("HDDS-1", "Open")))
	want(get(other), "v0  read ")

	many := make([]string, maxGoalIssues+1)
	for i := range many {
		many[i] = fmt.Sprintf("HDDS-%d", i+1)
	}
	read := apache("09:40")
	for name, rec := range map[string]*httptest.ResponseRecorder{
		"not until when":      pull(token, 5, "", two),
		"until one time":      pull(token, 5, `"2026-12-19T09:40:00Z"`, two),
		"too long a read":     pull(token, 5, `{"":"`+strings.Repeat("a", maxIssuesRead)+`"}`, two),
		"too many keys":       pull(token, 5, read, many),
		"a key that isn't":    pull(token, 5, read, []string{"HDDS-1) OR (key = X-1"}),
		"lowercase":           pull(token, 5, read, []string{"hdds-1"}),
		"no number":           pull(token, 5, read, []string{"HDDS-"}),
		"no project":          pull(token, 5, read, []string{"-1"}),
		"a site that isn't":   pull(token, 5, read, []string{"localhost/TEAM-12"}),
		"a link":              pull(token, 5, read, []string{"https://example.atlassian.net/browse/TEAM-12"}),
		"not an object":       pull(token, 5, read, two, &treehubv1.GoalIssue{Key: "HDDS-1", State: "[]"}),
		"no key":              pull(token, 5, read, two, &treehubv1.GoalIssue{State: "{}"}),
		"an item of no site":  pull(token, 5, read, two, issue("/TEAM-12", "Open")),
		"too long":            pull(token, 5, read, two, issue("HDDS-1", strings.Repeat("a", maxIssueState))),
		"too long, of a site": pull(token, 5, read, []string{strings.Repeat("a", maxIssueKey-len(".example/TEAM-12")+1) + ".example/TEAM-12"}),
	} {
		if rec.Code != http.StatusBadRequest {
			t.Errorf("%s: got %d %s", name, rec.Code, rec.Body)
		}
	}
	want(get(token), `v5 HDDS-1 {"status":"Resolved"}, HDDS-3 {"status":"Open"} read `+apache("09:00"))
	if res := e.do("POST", "/api/goals/issues", "", "{}"); res.Code != http.StatusUnauthorized {
		t.Errorf("signed out: got %d", res.Code)
	}

	// As many as a plan may link to, one with as long a state as it may have: an issue comes with its subtasks. And
	// one with as long a name
	long := issue("HDDS-1", strings.Repeat("a", maxIssueState-len(`{"status":""}`)))
	longest := issue(strings.Repeat("a", maxIssueKey-len(".example/TEAM-12"))+".example/TEAM-12", "Open")
	many[1] = longest.Key
	wantOK(t, pull(token, 5, read, many[:maxGoalIssues], long, longest))
	if g := decode[treehubv1.Goals](t, e.do("GET", "/api/goals", token, ""), http.StatusOK); g.IssuesVersion != 6 || len(g.Issues) != 3 || g.Issues[0].State != long.State || g.Issues[2].Key != longest.Key {
		t.Fatalf("got v%d, %d issues, the first of %d bytes", g.IssuesVersion, len(g.Issues), len(g.Issues[0].State))
	}

	// The plan links to none anymore
	wantOK(t, pull(token, 6, "{}", nil))
	want(get(token), "v7  read {}")
	wantOK(t, pull(token, 7, read, two, issue("HDDS-1", "Open")))

	// The issues go with the plan: a pull made from it is refused, and those of a new plan start over
	wantOK(t, e.do("DELETE", "/api/goals", token, ""))
	if n := e.count("SELECT COUNT(*) FROM goal_issues"); n != 0 {
		t.Fatalf("%d issues left of a deleted plan", n)
	}
	conflict(pull(token, 8, read, two, issue("HDDS-1", "Open")))
	plan(0, "Next 90 days")
	want(get(token), "v0  read {}")
	wantOK(t, pull(token, 0, read, two, issue("HDDS-1", "Open")))
	want(get(token), `v1 HDDS-1 {"status":"Open"} read `+read)

	// ... and with the account
	wantOK(t, e.do("DELETE", "/api/me", token, ""))
	if n := e.count("SELECT COUNT(*) FROM goal_issues"); n != 0 {
		t.Fatalf("%d issues left of a deleted account", n)
	}
}

// What names an issue: its key for Apache's Jira, and the site with it for Jira Cloud.
func TestIssueKeys(t *testing.T) {
	for _, key := range []string{
		"HDDS-1", "RATIS-2345", "A-1", "A1_B-10", "example.atlassian.net/TEAM-12", "a.b/A-1", "my-team.example.org/T2-3",
		"1.example/TEAM-12", strings.Repeat("A", maxIssueKey-2) + "-1", "example.atlassian.net/" + strings.Repeat("A", maxIssueKey-len("example.atlassian.net/-1")) + "-1",
	} {
		if !validIssueKey(key) {
			t.Errorf("%q is refused", key)
		}
	}
	for _, key := range []string{
		"", "HDDS", "HDDS-", "-1", "hdds-1", "HDDS-1a", "HDDS 1", "1HDDS-1", "_A-1", "HDDS--1", strings.Repeat("A", maxIssueKey-1) + "-1",
		"/TEAM-12", "example.atlassian.net/", "example.atlassian.net", "example.atlassian.net/team-12", "example.atlassian.net//TEAM-12",
		"localhost/TEAM-12", "Example.atlassian.net/TEAM-12", ".example.net/TEAM-12", "example.net./TEAM-12", "-example.net/TEAM-12",
		"example.net-/TEAM-12", "example.net:8080/TEAM-12", "exa mple.net/TEAM-12", "example_site.net/TEAM-12", "./TEAM-12", "a./TEAM-12",
		"https://example.atlassian.net/TEAM-12", "example.atlassian.net/browse/TEAM-12", "example.atlassian.net/TEAM-12/",
		"example.atlassian.net/" + strings.Repeat("A", maxIssueKey-len("example.atlassian.net/-1")+1) + "-1",
	} {
		if validIssueKey(key) {
			t.Errorf("%q is accepted", key)
		}
	}
}

func TestGoalShares(t *testing.T) {
	e := newTestEnv(t, Config{})
	// GitHub takes a login the same in any case
	owner := e.session("Octocat", 1)
	guest := e.session("hubot", 2)
	stranger := e.session("monalisa", 3)
	e.now = time.Date(2026, 12, 19, 10, 0, 0, 0, time.UTC)

	// The goals as a browser reads them: the plan, who it is shared with, and whose plans are shared with the user
	told := func(rec *httptest.ResponseRecorder) string {
		t.Helper()
		g := decode[treehubv1.Goals](t, rec, http.StatusOK)
		return fmt.Sprintf("%s | with %s | of %s", g.GetPlan(), strings.Join(g.SharedWith, ","), strings.Join(g.Others, ","))
	}
	get := func(token, of string) *httptest.ResponseRecorder {
		t.Helper()
		return e.do("GET", "/api/goals"+of, token, "")
	}
	plan := func(token string, version int, title string) *httptest.ResponseRecorder {
		t.Helper()
		body := jsonBody(t, &treehubv1.PutGoalsRequest{Plan: fmt.Sprintf(`{"title":%q}`, title)})
		return e.do("PUT", fmt.Sprintf("/api/goals?version=%d", version), token, body)
	}
	share := func(token string, guests ...string) *httptest.ResponseRecorder {
		t.Helper()
		return e.do("PUT", "/api/goals/shares", token, jsonBody(t, &treehubv1.PutGoalSharesRequest{Guests: guests}))
	}
	// Which lists a browser may write, and as who
	live := func(token, of string) string {
		t.Helper()
		l := decode[treehubv1.GoalsLive](t, e.do("GET", "/api/goals/live"+of, token, ""), http.StatusOK)
		if len(l.Doc) != 32 {
			t.Fatalf("the lists are named %q", l.Doc)
		}
		return fmt.Sprintf("%s as %s, owner %t", l.Doc, l.Login, l.Owner)
	}
	// The lists whose room the Worker tells of a request
	room := func(rec *httptest.ResponseRecorder) string {
		t.Helper()
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d; body: %s", rec.Code, rec.Body)
		}
		return rec.Header().Get(goalsDocHeader)
	}
	missing := func(rec *httptest.ResponseRecorder) {
		t.Helper()
		wantError(t, rec, http.StatusNotFound, "not_found")
		if doc := rec.Header().Get(goalsDocHeader); doc != "" {
			t.Fatalf("a refused request tells the room of %s", doc)
		}
	}
	want := func(got, want string) {
		t.Helper()
		if got != want {
			t.Fatalf("got  %s\nwant %s", got, want)
		}
	}

	// Without a plan, there is nothing to share, nor lists to write
	missing(share(owner, "hubot"))
	missing(e.do("GET", "/api/goals/live", owner, ""))
	want(told(get(owner, "")), " | with  | of ")

	// A plan comes with a name for its lists. Changing the plan tells their room
	doc := room(plan(owner, 0, "First 90 days"))
	want(live(owner, ""), doc+" as Octocat, owner true")
	want(live(owner, "?of=octocat"), doc+" as Octocat, owner true")
	want(room(plan(owner, 1, "90 days")), doc)
	wantError(t, plan(owner, 1, "Changed in another browser"), http.StatusConflict, "version_conflict")
	if rec := plan(owner, 1, "Changed in another browser"); rec.Header().Get(goalsDocHeader) != "" {
		t.Fatal("a refused change tells the room")
	}
	if rec := get(owner, ""); room(rec) != "" {
		t.Fatal("reading the goals tells the room")
	}

	// Nobody else reads it, nor writes its lists, until it is shared with them
	missing(get(guest, "?of=octocat"))
	missing(e.do("GET", "/api/goals/live?of=octocat", guest, ""))
	want(told(get(guest, "")), " | with  | of ")

	// Shared with two people, each once, one of whom has no account
	rec := share(owner, "Hubot", "a-friend", "hubot")
	want(room(rec), doc)
	want(told(rec), `{"title":"90 days"} | with a-friend,hubot | of `)
	want(told(get(owner, "")), `{"title":"90 days"} | with a-friend,hubot | of `)
	// The guest reads the plan as its user does, but not who else it is shared with
	want(told(get(guest, "?of=OCTOCAT")), `{"title":"90 days"} | with  | of `)
	want(told(get(guest, "")), " | with  | of Octocat")
	want(live(guest, "?of=octocat"), doc+" as hubot, owner false")
	missing(get(stranger, "?of=Octocat"))
	missing(e.do("GET", "/api/goals/live?of=Octocat", stranger, ""))
	missing(get(guest, "?of=nobody"))
	if res := e.do("GET", "/api/goals/live", "", ""); res.Code != http.StatusUnauthorized {
		t.Errorf("signed out: got %d", res.Code)
	}

	// What the browsers of its user read of the plan is for the guest too, and tells the room
	progress := jsonBody(t, &treehubv1.SaveGoalsProgressRequest{Progress: `{"merged":6}`, CheckedAt: "2026-12-19T09:30:00Z"})
	want(room(e.do("PUT", "/api/goals/progress", owner, progress)), doc)
	issues := jsonBody(t, &treehubv1.SaveGoalIssuesRequest{
		Read: `{"":"2026-12-19T09:30:00Z"}`, Keys: []string{"HDDS-1"}, Items: []*treehubv1.GoalIssue{{Key: "HDDS-1", State: `{"status":"Open"}`}},
	})
	want(room(e.do("POST", "/api/goals/issues", owner, issues)), doc)
	shared := decode[treehubv1.Goals](t, get(guest, "?of=octocat"), http.StatusOK)
	if shared.GetProgress() != `{"merged":6}` || len(shared.Issues) != 1 || shared.Issues[0].Key != "HDDS-1" {
		t.Fatalf("the guest reads %v", shared)
	}
	// ... while what a guest reads on GitHub is of a plan of their own, which they don't have
	want(room(e.do("PUT", "/api/goals/progress", guest, progress)), "")
	wantError(t, e.do("POST", "/api/goals/issues", guest, issues), http.StatusConflict, "version_conflict")

	// Shared with someone else instead
	want(told(share(owner, "monalisa")), `{"title":"90 days"} | with monalisa | of `)
	missing(get(guest, "?of=octocat"))
	missing(e.do("GET", "/api/goals/live?of=octocat", guest, ""))
	want(told(get(guest, "")), " | with  | of ")
	want(live(stranger, "?of=octocat"), doc+" as monalisa, owner false")

	many := make([]string, maxGoalGuests+1)
	for i := range many {
		many[i] = fmt.Sprintf("guest-%d", i)
	}
	for name, rec := range map[string]*httptest.ResponseRecorder{
		"too many":      share(owner, many...),
		"not a login":   share(owner, "not a login"),
		"none":          share(owner, ""),
		"with a dash":   share(owner, "-hubot"),
		"too long":      share(owner, strings.Repeat("a", 40)),
		"their own":     share(owner, "hubot", "OCTOCAT"),
		"not the names": e.do("PUT", "/api/goals/shares", owner, `{"guests":"hubot"}`),
	} {
		if rec.Code != http.StatusBadRequest {
			t.Errorf("%s: got %d %s", name, rec.Code, rec.Body)
		}
	}
	want(told(share(owner, many[:maxGoalGuests]...)), `{"title":"90 days"} | with `+strings.Join(sorted(many[:maxGoalGuests]), ",")+` | of `)
	want(told(share(owner, "monalisa", "hubot")), `{"title":"90 days"} | with hubot,monalisa | of `)

	// A user who changes their login on GitHub keeps their plan, and who it is shared with
	owner = e.session("The-Octocat", 1)
	want(told(get(guest, "")), " | with  | of The-Octocat")
	want(live(guest, "?of=the-octocat"), doc+" as hubot, owner false")

	// The lists are kept by their room, as the changes the editors made. They go with the plan, and so does who it
	// is shared with: its room is told. Then there is nothing to tell
	if _, err := e.db.Exec("INSERT INTO goal_updates (doc, seq, data) VALUES (?, 1, x'00'), (?, 2, x'01')", doc, doc); err != nil {
		t.Fatal(err)
	}
	if _, err := e.db.Exec("INSERT INTO goal_updates (doc, seq, data) VALUES ('no-such-lists', 1, x'00')"); err == nil {
		t.Fatal("changes were kept of lists without a plan")
	}
	want(room(e.do("DELETE", "/api/goals", owner, "")), doc)
	want(room(e.do("DELETE", "/api/goals", owner, "")), "")
	if n := e.count("SELECT (SELECT COUNT(*) FROM goal_updates) + (SELECT COUNT(*) FROM goal_shares)"); n != 0 {
		t.Fatalf("%d rows left of a deleted plan", n)
	}
	missing(get(guest, "?of=the-octocat"))
	missing(e.do("GET", "/api/goals/live?of=the-octocat", guest, ""))
	want(told(get(guest, "")), " | with  | of ")

	// The lists of a new plan have another name, and it is shared with nobody
	next := room(plan(owner, 0, "Next 90 days"))
	if next == doc || len(next) != 32 {
		t.Fatalf("the lists of a new plan are named %q, after %q", next, doc)
	}
	want(told(get(owner, "")), `{"title":"Next 90 days"} | with  | of `)
	missing(get(guest, "?of=the-octocat"))

	// A plan of one's own, next to the plans of others
	wantOK(t, e.do("DELETE", "/api/goals", guest, ""))
	room(plan(guest, 0, "Mine"))
	want(told(share(owner, "hubot")), `{"title":"Next 90 days"} | with hubot | of `)
	want(told(share(guest, "the-octocat")), `{"title":"Mine"} | with the-octocat | of The-Octocat`)
	want(told(get(owner, "")), `{"title":"Next 90 days"} | with hubot | of hubot`)

	// An account takes its plan with it: the room of its lists is told, and nobody reads it anymore
	if _, err := e.db.Exec("INSERT INTO goal_updates (doc, seq, data) VALUES (?, 1, x'00')", next); err != nil {
		t.Fatal(err)
	}
	want(room(e.do("DELETE", "/api/me", owner, "")), next)
	if n := e.count("SELECT (SELECT COUNT(*) FROM goal_updates) + (SELECT COUNT(*) FROM goal_shares WHERE login <> 'hubot')"); n != 0 {
		t.Fatalf("%d rows left of a deleted account", n)
	}
	missing(get(guest, "?of=the-octocat"))
	// Who the others share their plans with stays, also with a user who is gone
	want(told(get(guest, "")), `{"title":"Mine"} | with the-octocat | of `)
	want(room(e.do("DELETE", "/api/me", stranger, "")), "")
}

func sorted(values []string) []string {
	out := append([]string{}, values...)
	sort.Strings(out)
	return out
}
