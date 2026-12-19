package api

import (
	"fmt"
	"net/http"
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
