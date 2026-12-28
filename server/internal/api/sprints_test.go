package api

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	treehubv1 "github.com/peterxcli/treehub/server/gen/go/treehub/v1"
)

// newSprint makes a sprint plan of the user, and returns it.
func (e *testEnv) newSprint(token, title string) *treehubv1.SprintPlan {
	e.t.Helper()
	body := jsonBody(e.t, &treehubv1.PutSprintPlanRequest{Title: title})
	p := decode[treehubv1.SprintPlan](e.t, e.do("POST", "/api/sprints", token, body), http.StatusOK)
	if !validDoc(p.Id) {
		e.t.Fatalf("the plan is named %q", p.Id)
	}
	return p
}

// sprintTitles lists the sprint plans that a user reads, each after whose it is.
func (e *testEnv) sprintTitles(token string) string {
	e.t.Helper()
	res := decode[treehubv1.SprintPlans](e.t, e.do("GET", "/api/sprints", token, ""), http.StatusOK)
	titles := make([]string, 0, len(res.Plans))
	for _, p := range res.Plans {
		if !validDoc(p.Id) || p.CreatedAt == "" || p.Progress != nil || p.IssuesRead != "" {
			e.t.Fatalf("a listed plan is %v", p)
		}
		titles = append(titles, p.Owner+": "+p.Title)
	}
	return strings.Join(titles, ", ")
}

func TestSprints(t *testing.T) {
	e := newTestEnv(t, Config{})
	token := e.session("octocat", 1)
	other := e.session("hubot", 2)
	e.now = time.Date(2026, 12, 28, 10, 0, 0, 0, time.UTC)

	// A plan as a browser reads it: its title, whose it is and since when, then the progress and when it was read
	told := func(rec *httptest.ResponseRecorder) string {
		t.Helper()
		p := decode[treehubv1.SprintPlan](t, rec, http.StatusOK)
		return fmt.Sprintf("%s of %s, %s | %s at %s", p.Title, p.Owner, p.CreatedAt, p.GetProgress(), p.GetCheckedAt())
	}
	title := func(title string) string {
		return jsonBody(t, &treehubv1.PutSprintPlanRequest{Title: title})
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
	missing := func(rec *httptest.ResponseRecorder) {
		t.Helper()
		wantError(t, rec, http.StatusNotFound, "not_found")
	}

	// No plans yet. A new one has a name of its own and its title, and nothing was read for it
	want(e.sprintTitles(token), "")
	first := e.newSprint(token, "  Sprint 12\n")
	if first.Progress != nil || first.CheckedAt != nil || first.IssuesVersion != 0 || first.IssuesRead != "{}" || len(first.Issues)+len(first.SharedWith) != 0 {
		t.Fatalf("a new plan is %v", first)
	}
	path := "/api/sprints/" + first.Id
	want(told(e.do("GET", path, token, "")), "Sprint 12 of octocat, 2026-12-28T10:00:00.000Z |  at ")

	// A user has many, also of one title. The newest first, of those made at the same time too
	e.now = e.now.Add(time.Minute)
	second := e.newSprint(token, "Sprint 13")
	third := e.newSprint(token, "Sprint 13")
	if second.Id == first.Id || third.Id == second.Id {
		t.Fatalf("the plans are named %s, %s and %s", first.Id, second.Id, third.Id)
	}
	want(told(e.do("PUT", "/api/sprints/"+third.Id, token, title("Sprint 14"))), "Sprint 14 of octocat, 2026-12-28T10:01:00.000Z |  at ")
	want(e.sprintTitles(token), "octocat: Sprint 14, octocat: Sprint 13, octocat: Sprint 12")
	want(e.sprintTitles(other), "")

	// What a browser read on GitHub is of one plan, and an older read than the one saved changes nothing. A browser
	// whose clock is ahead read it now
	want(told(e.do("PUT", path+"/progress", token, progress(6, "2026-12-28T09:30:00Z"))), `Sprint 12 of octocat, 2026-12-28T10:00:00.000Z | {"merged":6} at 2026-12-28T09:30:00.000Z`)
	want(told(e.do("PUT", path+"/progress", token, progress(5, "2026-12-28T09:00:00Z"))), `Sprint 12 of octocat, 2026-12-28T10:00:00.000Z | {"merged":6} at 2026-12-28T09:30:00.000Z`)
	want(told(e.do("PUT", path+"/progress", token, progress(7, "2026-12-29T00:00:00Z"))), `Sprint 12 of octocat, 2026-12-28T10:00:00.000Z | {"merged":7} at 2026-12-28T10:01:00.000Z`)
	want(told(e.do("GET", "/api/sprints/"+second.Id, token, "")), "Sprint 13 of octocat, 2026-12-28T10:01:00.000Z |  at ")
	// The progress stays when the title changes
	want(told(e.do("PUT", path, token, title(" Sprint 12, again "))), `Sprint 12, again of octocat, 2026-12-28T10:00:00.000Z | {"merged":7} at 2026-12-28T10:01:00.000Z`)

	// For anybody else, there is no such plan
	missing(e.do("GET", path, other, ""))
	missing(e.do("PUT", path, other, title("Theirs")))
	missing(e.do("PUT", path+"/progress", other, progress(8, "2026-12-28T10:01:00Z")))
	wantOK(t, e.do("DELETE", path, other, ""))
	want(told(e.do("GET", path, token, "")), `Sprint 12, again of octocat, 2026-12-28T10:00:00.000Z | {"merged":7} at 2026-12-28T10:01:00.000Z`)

	// 32 hexadecimal digits name a plan, nothing else does: one of them names none
	nowhere := strings.Repeat("0", 32)
	for _, id := range []string{"12", strings.Repeat("A", 32), first.Id[1:], first.Id + "0", nowhere} {
		at := "/api/sprints/" + id
		missing(e.do("GET", at, token, ""))
		missing(e.do("PUT", at, token, title("Sprint 15")))
		missing(e.do("GET", at+"/live", token, ""))
		missing(e.do("PUT", at+"/shares", token, `{"guests":["hubot"]}`))
		missing(e.do("PUT", at+"/progress", token, progress(8, "2026-12-28T10:01:00Z")))
		if id != nowhere {
			missing(e.do("DELETE", at, token, ""))
			missing(e.do("POST", at+"/issues", token, `{"read":"{}"}`))
		}
	}

	long := strings.Repeat("é", maxSprintTitle)
	for name, body := range map[string]string{
		"no title":    `{}`,
		"none":        title(""),
		"spaces":      title(" \n\t "),
		"too long":    title(long + "s"),
		"not a title": `{"title":12}`,
		"not JSON":    `{`,
	} {
		for _, rec := range []*httptest.ResponseRecorder{e.do("POST", "/api/sprints", token, body), e.do("PUT", path, token, body)} {
			if rec.Code != http.StatusBadRequest {
				t.Errorf("title, %s: got %d %s", name, rec.Code, rec.Body)
			}
		}
	}
	for name, body := range map[string]string{
		"no progress":   `{"checked_at":"2026-12-28T09:00:00Z"}`,
		"not an object": `{"progress":"1","checked_at":"2026-12-28T09:00:00Z"}`,
		"no time":       `{"progress":"{}"}`,
		"too long":      jsonBody(t, &treehubv1.SaveGoalsProgressRequest{Progress: `{"a":"` + strings.Repeat("a", maxGoalsProgress) + `"}`, CheckedAt: "2026-12-28T09:00:00Z"}),
	} {
		if res := e.do("PUT", path+"/progress", token, body); res.Code != http.StatusBadRequest {
			t.Errorf("progress, %s: got %d %s", name, res.Code, res.Body)
		}
	}
	// As long as a title may be
	want(told(e.do("PUT", path, token, title(long))), long+` of octocat, 2026-12-28T10:00:00.000Z | {"merged":7} at 2026-12-28T10:01:00.000Z`)
	for _, rec := range []*httptest.ResponseRecorder{e.do("GET", "/api/sprints", "", ""), e.do("POST", "/api/sprints", "", title("Sprint 15")), e.do("GET", path, "", ""), e.do("DELETE", path, "", "")} {
		if rec.Code != http.StatusUnauthorized {
			t.Errorf("signed out: got %d", rec.Code)
		}
	}

	// Deleted, also twice: then there is no such plan, and the others are there
	wantOK(t, e.do("DELETE", path, token, ""))
	wantOK(t, e.do("DELETE", path, token, ""))
	missing(e.do("GET", path, token, ""))
	missing(e.do("PUT", path, token, title("Changed after it was deleted")))
	missing(e.do("PUT", path+"/progress", token, progress(8, "2026-12-28T10:01:00Z")))
	want(e.sprintTitles(token), "octocat: Sprint 14, octocat: Sprint 13")

	// An account takes its plans with it
	e.newSprint(other, "Theirs")
	wantOK(t, e.do("DELETE", "/api/me", token, ""))
	if n := e.count("SELECT COUNT(*) FROM sprint_plans WHERE login <> 'hubot'"); n != 0 {
		t.Fatalf("%d plans left of a deleted account", n)
	}
	want(e.sprintTitles(other), "hubot: Theirs")
}

func TestSprintLimit(t *testing.T) {
	e := newTestEnv(t, Config{})
	token := e.session("octocat", 1)
	other := e.session("hubot", 2)

	var last *treehubv1.SprintPlan
	for i := 0; i < maxSprintPlans; i++ {
		last = e.newSprint(token, fmt.Sprintf("Sprint %d", i+1))
	}
	one := jsonBody(t, &treehubv1.PutSprintPlanRequest{Title: "One too many"})
	wantError(t, e.do("POST", "/api/sprints", token, one), http.StatusBadRequest, "limit_reached")
	if n := e.count("SELECT COUNT(*) FROM sprint_plans"); n != maxSprintPlans {
		t.Fatalf("%d plans", n)
	}
	// The plans of the others don't count, nor those shared with the user
	shared := e.newSprint(other, "Theirs")
	decode[treehubv1.SprintPlan](t, e.do("PUT", "/api/sprints/"+shared.Id+"/shares", other, `{"guests":["octocat"]}`), http.StatusOK)
	wantOK(t, e.do("DELETE", "/api/sprints/"+last.Id, token, ""))
	e.newSprint(token, "In its place")
	wantError(t, e.do("POST", "/api/sprints", token, one), http.StatusBadRequest, "limit_reached")
}

func TestSprintIssues(t *testing.T) {
	e := newTestEnv(t, Config{})
	token := e.session("octocat", 1)
	other := e.session("hubot", 2)
	path := "/api/sprints/" + e.newSprint(token, "Sprint 12").Id
	next := "/api/sprints/" + e.newSprint(token, "Sprint 13").Id

	// The issues of a plan as a browser gets them: their version, each with its state, and until when each Jira was read
	get := func(token, path string) string {
		t.Helper()
		p := decode[treehubv1.SprintPlan](t, e.do("GET", path, token, ""), http.StatusOK)
		issues := make([]string, 0, len(p.Issues))
		for _, it := range p.Issues {
			issues = append(issues, it.Key+" "+it.State)
		}
		return fmt.Sprintf("v%d %s read %s", p.IssuesVersion, strings.Join(issues, ", "), p.IssuesRead)
	}
	issue := func(key, status string) *treehubv1.GoalIssue {
		return &treehubv1.GoalIssue{Key: key, State: fmt.Sprintf(`{"status":%q}`, status)}
	}
	pull := func(token, path string, version int32, read string, keys []string, items ...*treehubv1.GoalIssue) *httptest.ResponseRecorder {
		t.Helper()
		body := jsonBody(t, &treehubv1.SaveGoalIssuesRequest{Version: version, Read: read, Keys: keys, Items: items})
		return e.do("POST", path+"/issues", token, body)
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
	// An issue of Apache's Jira is under its key, one of Jira Cloud under its site and its key. Each Jira is read
	// until its own time
	cloud := "example.atlassian.net/TEAM-12"
	two := []string{"HDDS-1", cloud}
	apache := `{"":"2026-12-28T09:00:00Z"}`
	both := `{"":"2026-12-28T09:10:00Z","example.atlassian.net":"2026-12-28T09:05:00Z"}`

	// The first pull reads them all, the next ones what changed: without changes, only how far Jira was read
	want(get(token, path), "v0  read {}")
	wantOK(t, pull(token, path, 0, both, two, issue(cloud, "To Do"), issue("HDDS-1", "Open")))
	want(get(token, path), `v1 HDDS-1 {"status":"Open"}, example.atlassian.net/TEAM-12 {"status":"To Do"} read `+both)
	// Another browser pulled from the same version meanwhile: nothing is saved of this one
	conflict(pull(token, path, 0, apache, []string{"HDDS-1"}, issue("HDDS-1", "Resolved"), issue("HDDS-3", "Open")))
	want(get(token, path), `v1 HDDS-1 {"status":"Open"}, example.atlassian.net/TEAM-12 {"status":"To Do"} read `+both)
	// One changed, one is new, and the plan doesn't link to another anymore, nor to its Jira. One that the plan
	// doesn't link to isn't kept
	wantOK(t, pull(token, path, 1, apache, []string{"HDDS-1", "HDDS-3"}, issue("HDDS-1", "Resolved"), issue("HDDS-3", "Open"), issue("HDDS-4", "Open")))
	want(get(token, path), `v2 HDDS-1 {"status":"Resolved"}, HDDS-3 {"status":"Open"} read `+apache)
	wantOK(t, pull(token, path, 2, both, []string{"HDDS-1", "HDDS-3"}))
	want(get(token, path), `v3 HDDS-1 {"status":"Resolved"}, HDDS-3 {"status":"Open"} read `+both)

	// Each plan has its own issues, at their own version
	want(get(token, next), "v0  read {}")
	conflict(pull(token, next, 3, apache, two, issue("HDDS-1", "Open")))
	wantOK(t, pull(token, next, 0, apache, two, issue("HDDS-1", "Open")))
	want(get(token, next), `v1 HDDS-1 {"status":"Open"} read `+apache)
	want(get(token, path), `v3 HDDS-1 {"status":"Resolved"}, HDDS-3 {"status":"Open"} read `+both)

	// Only the browsers of its user pull the issues of a plan: those it is shared with get them
	conflict(pull(other, path, 3, apache, two, issue("HDDS-1", "Open")))
	decode[treehubv1.SprintPlan](t, e.do("PUT", path+"/shares", token, `{"guests":["hubot"]}`), http.StatusOK)
	conflict(pull(other, path, 3, apache, two, issue("HDDS-1", "Open")))
	want(get(other, path), `v3 HDDS-1 {"status":"Resolved"}, HDDS-3 {"status":"Open"} read `+both)

	many := make([]string, maxGoalIssues+1)
	for i := range many {
		many[i] = fmt.Sprintf("HDDS-%d", i+1)
	}
	for name, rec := range map[string]*httptest.ResponseRecorder{
		"not until when":    pull(token, path, 3, "", two),
		"until one time":    pull(token, path, 3, `"2026-12-28T09:40:00Z"`, two),
		"too long a read":   pull(token, path, 3, `{"":"`+strings.Repeat("a", maxIssuesRead)+`"}`, two),
		"too many keys":     pull(token, path, 3, apache, many),
		"a key that isn't":  pull(token, path, 3, apache, []string{"HDDS-1) OR (key = X-1"}),
		"a site that isn't": pull(token, path, 3, apache, []string{"localhost/TEAM-12"}),
		"not an object":     pull(token, path, 3, apache, two, &treehubv1.GoalIssue{Key: "HDDS-1", State: "[]"}),
		"no key":            pull(token, path, 3, apache, two, &treehubv1.GoalIssue{State: "{}"}),
		"too long":          pull(token, path, 3, apache, two, issue(cloud, strings.Repeat("a", maxIssueState))),
	} {
		if rec.Code != http.StatusBadRequest {
			t.Errorf("%s: got %d %s", name, rec.Code, rec.Body)
		}
	}
	want(get(token, path), `v3 HDDS-1 {"status":"Resolved"}, HDDS-3 {"status":"Open"} read `+both)
	if res := e.do("POST", path+"/issues", "", "{}"); res.Code != http.StatusUnauthorized {
		t.Errorf("signed out: got %d", res.Code)
	}

	// As many as a plan may link to
	wantOK(t, pull(token, path, 3, apache, many[:maxGoalIssues], issue("HDDS-200", "Open")))
	want(get(token, path), `v4 HDDS-1 {"status":"Resolved"}, HDDS-200 {"status":"Open"}, HDDS-3 {"status":"Open"} read `+apache)
	// The plan links to none anymore
	wantOK(t, pull(token, path, 4, "{}", nil))
	want(get(token, path), "v5  read {}")
	wantOK(t, pull(token, path, 5, apache, two, issue("HDDS-1", "Open")))

	// The issues go with the plan: a pull made from it is refused, as one of a plan that never was. Those of the
	// other plan stay
	wantOK(t, e.do("DELETE", path, token, ""))
	conflict(pull(token, path, 6, apache, two, issue("HDDS-1", "Open")))
	conflict(pull(token, "/api/sprints/"+strings.Repeat("0", 32), 0, apache, two, issue("HDDS-1", "Open")))
	if n := e.count("SELECT COUNT(*) FROM sprint_issues"); n != 1 {
		t.Fatalf("%d issues left, of two plans one of which was deleted", n)
	}
	want(get(token, next), `v1 HDDS-1 {"status":"Open"} read `+apache)

	// ... and with the account
	wantOK(t, e.do("DELETE", "/api/me", token, ""))
	if n := e.count("SELECT COUNT(*) FROM sprint_issues"); n != 0 {
		t.Fatalf("%d issues left of a deleted account", n)
	}
}

func TestSprintShares(t *testing.T) {
	e := newTestEnv(t, Config{})
	// GitHub takes a login the same in any case
	owner := e.session("Octocat", 1)
	guest := e.session("hubot", 2)
	stranger := e.session("monalisa", 3)
	e.now = time.Date(2026, 12, 28, 10, 0, 0, 0, time.UTC)

	// A plan as a browser reads it: its title, whose it is, who it is shared with, then what was read for it
	told := func(rec *httptest.ResponseRecorder) string {
		t.Helper()
		p := decode[treehubv1.SprintPlan](t, rec, http.StatusOK)
		return fmt.Sprintf("%s of %s | with %s | %s, %d issues", p.Title, p.Owner, strings.Join(p.SharedWith, ","), p.GetProgress(), len(p.Issues))
	}
	title := func(title string) string {
		return jsonBody(t, &treehubv1.PutSprintPlanRequest{Title: title})
	}
	share := func(token, path string, guests ...string) *httptest.ResponseRecorder {
		t.Helper()
		return e.do("PUT", path+"/shares", token, jsonBody(t, &treehubv1.PutGoalSharesRequest{Guests: guests}))
	}
	// Which document a browser may write, and as who
	live := func(token, path string) string {
		t.Helper()
		l := decode[treehubv1.GoalsLive](t, e.do("GET", path+"/live", token, ""), http.StatusOK)
		return fmt.Sprintf("%s as %s, owner %t", l.Doc, l.Login, l.Owner)
	}
	// The document whose room the Worker tells of a request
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

	// A plan is named as its document. Nobody is in the room of a new one, and reading a plan tells no room
	made := e.do("POST", "/api/sprints", owner, title("Sprint 12"))
	if room(made) != "" {
		t.Fatal("making a plan tells a room")
	}
	doc := decode[treehubv1.SprintPlan](t, made, http.StatusOK).Id
	path := "/api/sprints/" + doc
	want(live(owner, path), doc+" as Octocat, owner true")
	if room(e.do("GET", path, owner, ""))+room(e.do("GET", "/api/sprints", owner, ""))+room(e.do("GET", path+"/live", owner, "")) != "" {
		t.Fatal("reading a plan tells the room")
	}

	// Nobody else reads it, nor writes its document, until it is shared with them
	missing(e.do("GET", path, guest, ""))
	missing(e.do("GET", path+"/live", guest, ""))
	want(e.sprintTitles(guest), "")

	// Shared with two people, each once, one of whom has no account: the room is told
	rec := share(owner, path, "Hubot", "a-friend", "hubot")
	want(room(rec), doc)
	want(told(rec), "Sprint 12 of Octocat | with a-friend,hubot | , 0 issues")
	want(told(e.do("GET", path, owner, "")), "Sprint 12 of Octocat | with a-friend,hubot | , 0 issues")
	// The guest reads the plan as its user does, but not who else it is shared with
	want(told(e.do("GET", path, guest, "")), "Sprint 12 of Octocat | with  | , 0 issues")
	want(e.sprintTitles(guest), "Octocat: Sprint 12")
	want(live(guest, path), doc+" as hubot, owner false")
	missing(e.do("GET", path, stranger, ""))
	missing(e.do("GET", path+"/live", stranger, ""))
	want(e.sprintTitles(stranger), "")
	if res := e.do("GET", path+"/live", "", ""); res.Code != http.StatusUnauthorized {
		t.Errorf("signed out: got %d", res.Code)
	}

	// What its user changes of the plan, and what their browsers read for it, is for the guest too, and tells the room
	progress := jsonBody(t, &treehubv1.SaveGoalsProgressRequest{Progress: `{"merged":6}`, CheckedAt: "2026-12-28T09:30:00Z"})
	issues := jsonBody(t, &treehubv1.SaveGoalIssuesRequest{
		Read: `{"":"2026-12-28T09:30:00Z"}`, Keys: []string{"HDDS-1"}, Items: []*treehubv1.GoalIssue{{Key: "HDDS-1", State: `{"status":"Open"}`}},
	})
	want(room(e.do("PUT", path, owner, title("Sprint 12, again"))), doc)
	want(room(e.do("PUT", path+"/progress", owner, progress)), doc)
	want(room(e.do("POST", path+"/issues", owner, issues)), doc)
	want(told(e.do("GET", path, guest, "")), `Sprint 12, again of Octocat | with  | {"merged":6}, 1 issues`)

	// The guest writes its document, and changes nothing else of it
	later := jsonBody(t, &treehubv1.SaveGoalsProgressRequest{Progress: `{"merged":7}`, CheckedAt: "2026-12-28T09:40:00Z"})
	missing(e.do("PUT", path, guest, title("Theirs")))
	missing(share(guest, path, "monalisa"))
	missing(e.do("PUT", path+"/progress", guest, later))
	refused := e.do("POST", path+"/issues", guest, strings.Replace(issues, "Open", "Resolved", 1))
	wantError(t, refused, http.StatusConflict, "version_conflict")
	if rec := e.do("DELETE", path, guest, ""); room(rec)+refused.Header().Get(goalsDocHeader) != "" {
		t.Fatal("a guest who changes nothing tells the room")
	}
	want(told(e.do("GET", path, owner, "")), `Sprint 12, again of Octocat | with a-friend,hubot | {"merged":6}, 1 issues`)
	if n := e.count("SELECT COUNT(*) FROM sprint_issues WHERE state = ?", `{"status":"Open"}`); n != 1 {
		t.Fatal("a guest changed the issues")
	}

	// Shared with someone else instead
	want(told(share(owner, path, "monalisa")), `Sprint 12, again of Octocat | with monalisa | {"merged":6}, 1 issues`)
	missing(e.do("GET", path, guest, ""))
	missing(e.do("GET", path+"/live", guest, ""))
	want(e.sprintTitles(guest), "")
	want(live(stranger, path), doc+" as monalisa, owner false")

	many := make([]string, maxGoalGuests+1)
	for i := range many {
		many[i] = fmt.Sprintf("guest-%d", i)
	}
	for name, rec := range map[string]*httptest.ResponseRecorder{
		"too many":      share(owner, path, many...),
		"not a login":   share(owner, path, "not a login"),
		"none":          share(owner, path, ""),
		"with a dash":   share(owner, path, "-hubot"),
		"too long":      share(owner, path, strings.Repeat("a", 40)),
		"their own":     share(owner, path, "hubot", "OCTOCAT"),
		"not the names": e.do("PUT", path+"/shares", owner, `{"guests":"hubot"}`),
	} {
		if rec.Code != http.StatusBadRequest {
			t.Errorf("%s: got %d %s", name, rec.Code, rec.Body)
		}
	}
	want(told(share(owner, path, many[:maxGoalGuests]...)), `Sprint 12, again of Octocat | with `+strings.Join(sorted(many[:maxGoalGuests]), ",")+` | {"merged":6}, 1 issues`)
	want(told(share(owner, path, "monalisa", "hubot")), `Sprint 12, again of Octocat | with hubot,monalisa | {"merged":6}, 1 issues`)

	// Each plan is shared on its own. A user reads their plans next to those of others, the newest first
	e.now = e.now.Add(time.Minute)
	alone := e.newSprint(owner, "Sprint 13")
	theirs := e.newSprint(guest, "Theirs")
	want(told(e.do("GET", "/api/sprints/"+alone.Id, owner, "")), "Sprint 13 of Octocat | with  | , 0 issues")
	missing(e.do("GET", "/api/sprints/"+alone.Id, guest, ""))
	want(e.sprintTitles(owner), "Octocat: Sprint 13, Octocat: Sprint 12, again")
	want(e.sprintTitles(guest), "hubot: Theirs, Octocat: Sprint 12, again")
	want(told(share(guest, "/api/sprints/"+theirs.Id, "octocat")), "Theirs of hubot | with octocat | , 0 issues")
	want(e.sprintTitles(owner), "hubot: Theirs, Octocat: Sprint 13, Octocat: Sprint 12, again")

	// A user who changes their login on GitHub keeps their plans, and who they are shared with. What the others share
	// with them goes by their login
	owner = e.session("The-Octocat", 1)
	want(live(owner, path), doc+" as The-Octocat, owner true")
	want(told(e.do("GET", path, guest, "")), `Sprint 12, again of The-Octocat | with  | {"merged":6}, 1 issues`)
	want(e.sprintTitles(owner), "The-Octocat: Sprint 13, The-Octocat: Sprint 12, again")
	want(told(share(guest, "/api/sprints/"+theirs.Id, "the-octocat")), "Theirs of hubot | with the-octocat | , 0 issues")
	want(e.sprintTitles(owner), "hubot: Theirs, The-Octocat: Sprint 13, The-Octocat: Sprint 12, again")

	// The document is kept by its room, as the changes the editors made. They go with the plan, and so does who it
	// is shared with: its room is told. Then there is nothing to tell
	if _, err := e.db.Exec("INSERT INTO sprint_updates (doc, seq, data) VALUES (?, 1, x'00'), (?, 2, x'01'), (?, 1, x'00')", doc, doc, alone.Id); err != nil {
		t.Fatal(err)
	}
	if _, err := e.db.Exec("INSERT INTO sprint_updates (doc, seq, data) VALUES ('no-such-plan', 1, x'00')"); err == nil {
		t.Fatal("changes were kept of a document without a plan")
	}
	want(room(e.do("DELETE", path, owner, "")), doc)
	want(room(e.do("DELETE", path, owner, "")), "")
	if n := e.count("SELECT (SELECT COUNT(*) FROM sprint_updates WHERE doc = ?1) + (SELECT COUNT(*) FROM sprint_shares WHERE doc = ?1) + (SELECT COUNT(*) FROM sprint_issues)", doc); n != 0 {
		t.Fatalf("%d rows left of a deleted plan", n)
	}
	missing(e.do("GET", path, guest, ""))
	missing(e.do("GET", path+"/live", guest, ""))
	missing(share(owner, path, "hubot"))
	want(e.sprintTitles(guest), "hubot: Theirs")

	// An account takes its plans with it, their documents and who they are shared with: nobody reads them anymore
	want(told(share(owner, "/api/sprints/"+alone.Id, "hubot")), "Sprint 13 of The-Octocat | with hubot | , 0 issues")
	wantOK(t, e.do("DELETE", "/api/me", owner, ""))
	if n := e.count("SELECT (SELECT COUNT(*) FROM sprint_plans WHERE login <> 'hubot') + (SELECT COUNT(*) FROM sprint_updates) + (SELECT COUNT(*) FROM sprint_shares WHERE doc <> ?)", theirs.Id); n != 0 {
		t.Fatalf("%d rows left of a deleted account", n)
	}
	missing(e.do("GET", "/api/sprints/"+alone.Id, guest, ""))
	// Who the others share their plans with stays, also with a user who is gone
	want(told(e.do("GET", "/api/sprints/"+theirs.Id, guest, "")), "Theirs of hubot | with the-octocat | , 0 issues")
}
