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
	e.now = time.Date(2026, 12, 19, 10, 0, 0, 0, time.UTC)

	// The issues as a browser gets them: their version, each with its state, and until when Jira was read
	told := func(g *treehubv1.Goals) string {
		issues := make([]string, 0, len(g.Issues))
		for _, it := range g.Issues {
			issues = append(issues, it.Key+" "+it.State)
		}
		return fmt.Sprintf("v%d %s at %s", g.IssuesVersion, strings.Join(issues, ", "), g.GetIssuesCheckedAt())
	}
	get := func(token string) string {
		t.Helper()
		return told(decode[treehubv1.Goals](t, e.do("GET", "/api/goals", token, ""), http.StatusOK))
	}
	issue := func(key, status string) *treehubv1.GoalIssue {
		return &treehubv1.GoalIssue{Key: key, State: fmt.Sprintf(`{"status":%q}`, status)}
	}
	pull := func(token string, version int32, at string, keys []string, items ...*treehubv1.GoalIssue) *httptest.ResponseRecorder {
		t.Helper()
		body := jsonBody(t, &treehubv1.SaveGoalIssuesRequest{Version: version, CheckedAt: at, Keys: keys, Items: items})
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

	// Without a plan, there are no issues to save
	conflict(pull(token, 0, "2026-12-19T09:00:00Z", two, issue("HDDS-1", "Open")))
	want(get(token), "v0  at ")
	plan(0, "First 90 days")
	want(get(token), "v0  at ")

	// The first pull reads them all, the next ones what changed: without changes, only how far Jira was read
	wantOK(t, pull(token, 0, "2026-12-19T09:00:00Z", two, issue("RATIS-2", "Open"), issue("HDDS-1", "Open")))
	want(get(token), `v1 HDDS-1 {"status":"Open"}, RATIS-2 {"status":"Open"} at 2026-12-19T09:00:00.000Z`)
	wantOK(t, pull(token, 1, "2026-12-19T09:10:00Z", two))
	want(get(token), `v2 HDDS-1 {"status":"Open"}, RATIS-2 {"status":"Open"} at 2026-12-19T09:10:00.000Z`)
	// Another browser pulled from the same version meanwhile: nothing is saved of this one
	conflict(pull(token, 1, "2026-12-19T09:20:00Z", []string{"HDDS-1"}, issue("HDDS-1", "Resolved"), issue("HDDS-3", "Open")))
	want(get(token), `v2 HDDS-1 {"status":"Open"}, RATIS-2 {"status":"Open"} at 2026-12-19T09:10:00.000Z`)

	// One changed, one is new, and the plan doesn't link to another anymore. One that the plan doesn't link to isn't kept
	wantOK(t, pull(token, 2, "2026-12-19T09:30:00Z", []string{"HDDS-1", "HDDS-3"}, issue("HDDS-1", "Resolved"), issue("HDDS-3", "Open"), issue("HDDS-4", "Open")))
	want(get(token), `v3 HDDS-1 {"status":"Resolved"}, HDDS-3 {"status":"Open"} at 2026-12-19T09:30:00.000Z`)
	// How far Jira was read never goes back, and is now at the latest, for a browser whose clock is ahead
	wantOK(t, pull(token, 3, "2026-12-19T09:00:00Z", []string{"HDDS-1", "HDDS-3"}))
	want(get(token), `v4 HDDS-1 {"status":"Resolved"}, HDDS-3 {"status":"Open"} at 2026-12-19T09:30:00.000Z`)
	wantOK(t, pull(token, 4, "2026-12-20T00:00:00Z", []string{"HDDS-1", "HDDS-3"}))
	want(get(token), `v5 HDDS-1 {"status":"Resolved"}, HDDS-3 {"status":"Open"} at 2026-12-19T10:00:00.000Z`)

	// A change of the plan has its own version, and answers the issues too. Those of another user are their own
	changed := plan(1, "90 days")
	want(fmt.Sprintf("v%d %s", changed.Version, told(changed)), `v2 v5 HDDS-1 {"status":"Resolved"}, HDDS-3 {"status":"Open"} at 2026-12-19T10:00:00.000Z`)
	conflict(pull(other, 5, "2026-12-19T09:00:00Z", two, issue("HDDS-1", "Open")))
	want(get(other), "v0  at ")

	many := make([]string, maxGoalIssues+1)
	for i := range many {
		many[i] = fmt.Sprintf("HDDS-%d", i+1)
	}
	at := "2026-12-19T09:40:00Z"
	for name, rec := range map[string]*httptest.ResponseRecorder{
		"no time":          pull(token, 5, "", two),
		"too many keys":    pull(token, 5, at, many),
		"a key that isn't": pull(token, 5, at, []string{"HDDS-1) OR (key = X-1"}),
		"lowercase":        pull(token, 5, at, []string{"hdds-1"}),
		"no number":        pull(token, 5, at, []string{"HDDS-"}),
		"no project":       pull(token, 5, at, []string{"-1"}),
		"not an object":    pull(token, 5, at, two, &treehubv1.GoalIssue{Key: "HDDS-1", State: "[]"}),
		"no key":           pull(token, 5, at, two, &treehubv1.GoalIssue{State: "{}"}),
		"too long":         pull(token, 5, at, two, issue("HDDS-1", strings.Repeat("a", maxIssueState))),
	} {
		if rec.Code != http.StatusBadRequest {
			t.Errorf("%s: got %d %s", name, rec.Code, rec.Body)
		}
	}
	want(get(token), `v5 HDDS-1 {"status":"Resolved"}, HDDS-3 {"status":"Open"} at 2026-12-19T10:00:00.000Z`)
	if res := e.do("POST", "/api/goals/issues", "", "{}"); res.Code != http.StatusUnauthorized {
		t.Errorf("signed out: got %d", res.Code)
	}

	// The plan links to none anymore
	wantOK(t, pull(token, 5, at, nil))
	want(get(token), "v6  at 2026-12-19T10:00:00.000Z")
	wantOK(t, pull(token, 6, at, two, issue("HDDS-1", "Open")))

	// The issues go with the plan: a pull made from it is refused, and those of a new plan start over
	wantOK(t, e.do("DELETE", "/api/goals", token, ""))
	if n := e.count("SELECT COUNT(*) FROM goal_issues"); n != 0 {
		t.Fatalf("%d issues left of a deleted plan", n)
	}
	conflict(pull(token, 7, at, two, issue("HDDS-1", "Open")))
	plan(0, "Next 90 days")
	want(get(token), "v0  at ")
	wantOK(t, pull(token, 0, at, two, issue("HDDS-1", "Open")))
	want(get(token), `v1 HDDS-1 {"status":"Open"} at 2026-12-19T09:40:00.000Z`)

	// ... and with the account
	wantOK(t, e.do("DELETE", "/api/me", token, ""))
	if n := e.count("SELECT COUNT(*) FROM goal_issues"); n != 0 {
		t.Fatalf("%d issues left of a deleted account", n)
	}
}
