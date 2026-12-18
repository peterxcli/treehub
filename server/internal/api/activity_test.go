package api

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	treehubv1 "github.com/peterxcli/treehub/server/gen/go/treehub/v1"
)

// happened is an item of the activity: something on GitHub, at a time of the day before the tests.
func happened(id, clock, title string) *treehubv1.ActivityItem {
	return &treehubv1.ActivityItem{Id: id, At: "2026-12-17T" + clock + "Z", Details: fmt.Sprintf(`{"title":%q}`, title)}
}

func activity(t *testing.T, at string, items ...*treehubv1.ActivityItem) string {
	t.Helper()
	body := &treehubv1.SaveActivityRequest{Items: items}
	if at != "" {
		body.CheckedAt = &at
	}
	return jsonBody(t, body)
}

func TestActivity(t *testing.T) {
	e := newTestEnv(t, Config{})
	token := e.session("octocat", 1)
	other := e.session("hubot", 2)
	e.now = time.Date(2026, 12, 18, 10, 0, 0, 0, time.UTC)

	// The status as a browser reads it: until when it is saved, from when, and "paused"
	told := func(status *treehubv1.ActivityStatus) string {
		out := fmt.Sprintf("until %s from %s", status.GetCheckedAt(), status.GetFrom())
		if status.Paused {
			out += " paused"
		}
		return out
	}
	change := func(method, path, token, body string) string {
		t.Helper()
		return told(decode[treehubv1.ActivityStatus](t, e.do(method, path, token, body), http.StatusOK))
	}
	save := func(token, body string) string {
		t.Helper()
		return change("POST", "/api/activity", token, body)
	}
	// A page as a browser lists it: the status, then the title of each item
	list := func(token, query string) (string, string) {
		t.Helper()
		page := decode[treehubv1.ListActivityResponse](t, e.do("GET", "/api/activity"+query, token, ""), http.StatusOK)
		out := told(page.Status)
		for _, it := range page.Items {
			out += " | " + strings.TrimSuffix(strings.TrimPrefix(it.Details, `{"title":"`), `"}`)
		}
		return out, page.GetNextCursor()
	}
	want := func(got, want string) {
		t.Helper()
		if got != want {
			t.Fatalf("got  %s\nwant %s", got, want)
		}
	}
	all := func(token string) string {
		t.Helper()
		got, _ := list(token, "")
		return got
	}
	want(all(token), "until  from ")

	// The latest first, whatever the order they are saved in. A read in two parts: only the last one tells until when.
	want(save(token, activity(t, "", happened("event:2", "09:00:00", "Pushed"), happened("event:10", "09:00:00", "Reviewed"))), "until  from ")
	want(save(token, activity(t, "2026-12-18T09:59:00Z", happened("RRE_kw-1=", "08:30:00.5", "Asked"))), "until 2026-12-18T09:59:00.000Z from ")
	want(all(token), "until 2026-12-18T09:59:00.000Z from  | Pushed | Reviewed | Asked")
	want(all(other), "until  from ")

	// Read again on GitHub: what is saved stays as it is, and the rest is added. The position never goes back.
	want(save(token, activity(t, "2026-12-18T09:00:00Z", happened("event:2", "11:00:00", "Pushed again"), happened("event:3", "23:59:59", "Commented"))),
		"until 2026-12-18T09:59:00.000Z from ")
	want(all(token), "until 2026-12-18T09:59:00.000Z from  | Commented | Pushed | Reviewed | Asked")
	// Nothing new: only the position moves, to now at the latest
	want(save(token, activity(t, "2026-12-19T00:00:00Z")), "until 2026-12-18T10:00:00.000Z from ")

	// Pages don't repeat nor skip items
	first, cursor := list(token, "?limit=3")
	want(first, "until 2026-12-18T10:00:00.000Z from  | Commented | Pushed | Reviewed")
	rest, end := list(token, "?limit=3&cursor="+cursor)
	want(rest+end, "until 2026-12-18T10:00:00.000Z from  | Asked")

	// Paused: nothing is saved, and the position stays. Once resumed, what happened meanwhile stays out
	want(change("PUT", "/api/activity/status", token, `{"paused":true}`), "until 2026-12-18T10:00:00.000Z from  paused")
	e.now = e.now.Add(3 * time.Hour)
	later := func(id, clock, title string) *treehubv1.ActivityItem {
		return &treehubv1.ActivityItem{Id: id, At: "2026-12-18T" + clock + "Z", Details: fmt.Sprintf(`{"title":%q}`, title)}
	}
	want(save(token, activity(t, "2026-12-18T12:00:00Z", later("event:4", "12:00:00", "While paused"))), "until 2026-12-18T10:00:00.000Z from  paused")
	want(all(token), "until 2026-12-18T10:00:00.000Z from  paused | Commented | Pushed | Reviewed | Asked")
	want(change("PUT", "/api/activity/status", token, `{}`), "until 2026-12-18T10:00:00.000Z from 2026-12-18T13:00:00.000Z")
	want(change("GET", "/api/activity/status", token, ""), "until 2026-12-18T10:00:00.000Z from 2026-12-18T13:00:00.000Z")
	e.now = e.now.Add(time.Hour)
	want(save(token, activity(t, "2026-12-18T14:00:00Z", later("event:4", "12:00:00", "While paused"), later("event:5", "13:00:00", "Resumed"))),
		"until 2026-12-18T14:00:00.000Z from 2026-12-18T13:00:00.000Z")
	want(all(token), "until 2026-12-18T14:00:00.000Z from 2026-12-18T13:00:00.000Z | Resumed | Commented | Pushed | Reviewed | Asked")

	// Cleared for good: GitHub still tells what happened before, and it isn't saved again
	e.now = e.now.Add(time.Hour)
	want(change("DELETE", "/api/activity", token, ""), "until 2026-12-18T14:00:00.000Z from 2026-12-18T15:00:00.000Z")
	want(save(token, activity(t, "", later("event:5", "13:00:00", "Resumed"), later("event:6", "15:00:00.001", "After"))),
		"until 2026-12-18T14:00:00.000Z from 2026-12-18T15:00:00.000Z")
	want(all(token), "until 2026-12-18T14:00:00.000Z from 2026-12-18T15:00:00.000Z | After")

	// What is older than a year goes when something is saved
	e.now = time.Date(2027, 12, 18, 16, 0, 0, 0, time.UTC)
	token = e.session("octocat", 1) // the session of last year expired
	want(save(token, activity(t, "", &treehubv1.ActivityItem{Id: "event:7", At: "2027-12-18T08:00:00Z", Details: `{"title":"A year later"}`})),
		"until 2026-12-18T14:00:00.000Z from 2026-12-18T15:00:00.000Z")
	want(all(token), "until 2026-12-18T14:00:00.000Z from 2026-12-18T15:00:00.000Z | A year later")

	for name, body := range map[string]string{
		"no id":         `{"items":[{"at":"2026-12-17T09:00:00Z","details":"{}"}]}`,
		"a space":       `{"items":[{"id":"event 1","at":"2026-12-17T09:00:00Z","details":"{}"}]}`,
		"no time":       `{"items":[{"id":"event:1","details":"{}"}]}`,
		"not an object": `{"items":[{"id":"event:1","at":"2026-12-17T09:00:00Z","details":"[]"}]}`,
		"not JSON":      `{"items":[{"id":"event:1","at":"2026-12-17T09:00:00Z","details":"{"}]}`,
		"too long":      activity(t, "", &treehubv1.ActivityItem{Id: "event:1", At: "2026-12-17T09:00:00Z", Details: `{"title":"` + strings.Repeat("a", maxActivityDetails) + `"}`}),
		"too many":      activity(t, "", make([]*treehubv1.ActivityItem, maxActivityBatch+1)...),
		"a bad time":    `{"checked_at":"yesterday"}`,
	} {
		if res := e.do("POST", "/api/activity", token, body); res.Code != http.StatusBadRequest {
			t.Errorf("%s: got %d %s", name, res.Code, res.Body)
		}
	}
	for _, query := range []string{"?limit=0", "?limit=301", "?cursor=x", "?cursor=MjAyNi0xMi0xN1QwOTowMDowMFogZXZlbnQ6MQ"} {
		if res := e.do("GET", "/api/activity"+query, token, ""); res.Code != http.StatusBadRequest {
			t.Errorf("%s: got %d %s", query, res.Code, res.Body)
		}
	}
	if res := e.do("GET", "/api/activity", "", ""); res.Code != http.StatusUnauthorized {
		t.Errorf("signed out: got %d", res.Code)
	}
}

// The oldest items make room, and an account takes its activity with it.
func TestActivityLimit(t *testing.T) {
	e := newTestEnv(t, Config{MaxActivityItems: 3})
	token := e.session("octocat", 1)
	e.now = time.Date(2026, 12, 18, 10, 0, 0, 0, time.UTC)
	var items []*treehubv1.ActivityItem
	for i := 1; i <= 5; i++ {
		items = append(items, happened(fmt.Sprintf("event:%d", i), fmt.Sprintf("0%d:00:00", i), fmt.Sprint(i)))
	}
	decode[treehubv1.ActivityStatus](t, e.do("POST", "/api/activity", token, activity(t, "", items...)), http.StatusOK)
	page := decode[treehubv1.ListActivityResponse](t, e.do("GET", "/api/activity", token, ""), http.StatusOK)
	var kept []string
	for _, it := range page.Items {
		kept = append(kept, it.Id)
	}
	if got := strings.Join(kept, " "); got != "event:5 event:4 event:3" {
		t.Fatalf("kept %s", got)
	}

	decode[treehubv1.OkResponse](t, e.do("DELETE", "/api/me", token, ""), http.StatusOK)
	if n := e.count("SELECT COUNT(*) FROM activity"); n != 0 {
		t.Fatalf("%d rows left of a deleted account", n)
	}
}
