package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	treehubv1 "github.com/peterxcli/treehub/server/gen/go/treehub/v1"
)

func jsonBody(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// update is a pull of a browser: what it read of some pull requests, until `at` ("" while it has more to save).
func update(t *testing.T, version int32, at string, items ...*treehubv1.QueueItem) string {
	t.Helper()
	body := &treehubv1.SaveQueueUpdatesRequest{Version: version, Items: items}
	if at != "" {
		body.CheckedAt = &at
	}
	return jsonBody(t, body)
}

func read(number int32, state string) *treehubv1.QueueItem {
	json := fmt.Sprintf(`{"state":%q}`, state)
	return &treehubv1.QueueItem{Repo: "octo-org/TOOLS", Number: number, State: &json}
}

func TestQueueUpdates(t *testing.T) {
	e := newTestEnv(t, Config{})
	token := e.session("octocat", 1)
	e.now = time.Date(2026, 12, 16, 10, 0, 0, 0, time.UTC)
	for _, n := range []string{"1", "2", "3"} {
		decode[treehubv1.QueueItem](t, e.do("PUT", "/api/queue/Octo-Org/tools/"+n, token, `{"title":"Old `+n+`","note":"Mine"}`), http.StatusOK)
	}
	other := e.session("hubot", 2)
	decode[treehubv1.QueueItem](t, e.do("PUT", "/api/queue/octo-org/tools/1", other, ""), http.StatusOK)

	save := func(body string) string {
		t.Helper()
		res := decode[treehubv1.SaveQueueUpdatesResponse](t, e.do("POST", "/api/queue/updates", token, body), http.StatusOK)
		return fmt.Sprintf("%d %s", res.Version, res.GetCheckedAt())
	}
	// The queue as a browser lists it: its version and progress, then each state, the latest added first.
	queue := func(token string) string {
		t.Helper()
		list := decode[treehubv1.ListQueueResponse](t, e.do("GET", "/api/queue", token, ""), http.StatusOK)
		out := fmt.Sprintf("%d %s", list.Version, list.GetCheckedAt())
		for _, it := range list.Items {
			out += fmt.Sprintf(" | %s %s %d", it.GetTitle(), it.GetState(), it.Version)
		}
		return out
	}
	want := func(got, want string) {
		t.Helper()
		if got != want {
			t.Fatalf("got  %s\nwant %s", got, want)
		}
	}
	want(queue(token), "0  | Old 3  1 | Old 2  1 | Old 1  1")

	// A pull in two parts: only the last one tells until when. 4 was removed meanwhile.
	renamed := read(1, "it's \"open\" 需要")
	title := " Checksums "
	renamed.Title = &title
	want(save(update(t, 0, "", renamed, read(4, "gone"))), "1 ")
	want(save(update(t, 1, "2026-12-16T09:00:00Z", read(3, "merged"))), "2 2026-12-16T09:00:00.000Z")
	after := `2 2026-12-16T09:00:00.000Z | Old 3 {"state":"merged"} 1 | Old 2  1 | Checksums {"state":"it's \"open\" 需要"} 1`
	want(queue(token), after)
	want(queue(other), "0  |   1")

	// Another browser pulled from an older version: nothing of it is saved, not even its progress.
	for _, version := range []int32{0, 1, 3} {
		wantError(t, e.do("POST", "/api/queue/updates", token, update(t, version, "2026-12-16T09:30:00Z", read(2, "lost"), read(3, "lost"))),
			http.StatusConflict, "version_conflict")
		wantError(t, e.do("POST", "/api/queue/updates", token, update(t, version, "2026-12-16T09:30:00Z")), http.StatusConflict, "version_conflict")
	}
	want(queue(token), after)

	// Nothing changed: only the progress moves, never back nor into the future.
	want(save(update(t, 2, "2026-12-16T09:30:00Z")), "3 2026-12-16T09:30:00.000Z")
	want(save(update(t, 3, "2026-12-16T08:00:00Z")), "4 2026-12-16T09:30:00.000Z")
	want(save(update(t, 4, "2026-12-16T11:00:00Z")), "5 2026-12-16T10:00:00.000Z")
	want(save(update(t, 5, "")), "6 2026-12-16T10:00:00.000Z")
	want(queue(token), strings.Replace(after, "2 2026-12-16T09:00", "6 2026-12-16T10:00", 1))

	// The changes of the user don't count as pulls, nor pulls as theirs.
	decode[treehubv1.QueueItem](t, e.do("PATCH", "/api/queue/octo-org/tools/3?version=1", token, `{"note":"Changed"}`), http.StatusOK)
	want(save(update(t, 6, "", read(3, "closed"))), "7 2026-12-16T10:00:00.000Z")
	decode[treehubv1.QueueItem](t, e.do("PATCH", "/api/queue/octo-org/tools/3?version=2", token, `{"note":"Again"}`), http.StatusOK)

	// The titles saved are the ones searched.
	found := func(q string) int {
		return len(decode[treehubv1.SearchResponse](t, e.do("GET", "/api/search?q="+q, token, ""), http.StatusOK).Results)
	}
	if found("checksum") != 1 || found("old") != 2 {
		t.Fatalf("search: checksum %d, old %d", found("checksum"), found("old"))
	}

	// One invalid item, and nothing is saved.
	big, bad := `{"x":"`+strings.Repeat("x", maxStateLength)+`"}`, "{"
	many := make([]*treehubv1.QueueItem, maxSavedItems+1)
	for i := range many {
		many[i] = read(2, "x")
	}
	for name, body := range map[string]string{
		"not JSON": "{", "not an array": `{"version":7,"items":{}}`, "null": `{"version":7,"items":[null]}`,
		"bad time":  update(t, 7, "yesterday", read(2, "x")),
		"too many":  update(t, 7, "", many...),
		"no number": update(t, 7, "", read(2, "x"), read(0, "x")),
		"bad repo":  update(t, 7, "", read(2, "x"), &treehubv1.QueueItem{Repo: "tools", Number: 1, State: &bad}),
		"no state":  update(t, 7, "", read(2, "x"), &treehubv1.QueueItem{Repo: "octo-org/tools", Number: 1}),
		"bad state": update(t, 7, "", read(2, "x"), &treehubv1.QueueItem{Repo: "octo-org/tools", Number: 1, State: &bad}),
		"big state": update(t, 7, "", read(2, "x"), &treehubv1.QueueItem{Repo: "octo-org/tools", Number: 1, State: &big}),
	} {
		t.Run(name, func(t *testing.T) {
			wantError(t, e.do("POST", "/api/queue/updates", token, body), http.StatusBadRequest, "invalid_body")
		})
	}
	if n := e.count("SELECT COUNT(*) FROM queue_items WHERE number = 2 AND state IS NOT NULL"); n != 0 {
		t.Fatal("an invalid update was saved")
	}
}

// Browsers that pull at the same time: one saves everything it read, the others nothing.
func TestQueueUpdatesAtOnce(t *testing.T) {
	e := newTestEnv(t, Config{})
	token := e.session("octocat", 1)
	for n := 1; n <= 5; n++ {
		decode[treehubv1.QueueItem](t, e.do("PUT", fmt.Sprintf("/api/queue/octo-org/tools/%d", n), token, ""), http.StatusOK)
	}
	for round := int32(0); round < 10; round++ {
		codes := make([]int, 8)
		var wg sync.WaitGroup
		for browser := range codes {
			var items []*treehubv1.QueueItem
			for n := int32(1); n <= 5; n++ {
				items = append(items, read(n, fmt.Sprintf("round %d browser %d", round, browser)))
			}
			body := update(t, round, "", items...)
			wg.Go(func() { codes[browser] = e.do("POST", "/api/queue/updates", token, body).Code })
		}
		wg.Wait()
		winner := -1
		for browser, code := range codes {
			if code == http.StatusOK && winner < 0 {
				winner = browser
			} else if code != http.StatusConflict {
				t.Fatalf("round %d: %v", round, codes)
			}
		}
		state := fmt.Sprintf(`{"state":"round %d browser %d"}`, round, winner)
		if n := e.count("SELECT COUNT(*) FROM queue_items WHERE state = '" + state + "'"); n != 5 {
			t.Fatalf("round %d: %d states of browser %d", round, n, winner)
		}
	}
}

func TestBookmarkDetails(t *testing.T) {
	e := newTestEnv(t, Config{})
	token := e.session("octocat", 1)
	const path = "/api/bookmarks/octo-org/tools"
	decode[treehubv1.Bookmark](t, e.do("PUT", path, token, ""), http.StatusOK)
	decode[treehubv1.Bookmark](t, e.do("PUT", path, e.session("hubot", 2), ""), http.StatusOK)
	details := func(at string) string { return `{"stars":3,"fetchedAt":"2026-12-16T` + at + `:00.000Z"}` }
	// The latest read is kept, whichever is saved last
	for _, c := range [][2]string{{"10:00", "10:00"}, {"09:00", "10:00"}, {"11:00", "11:00"}} {
		d := details(c[0])
		wantOK(t, e.do("POST", "/api/bookmarks/details", token, jsonBody(t, &treehubv1.SaveBookmarkDetailsRequest{Items: []*treehubv1.Bookmark{
			{Repo: "Octo-Org/tools", Details: &d}, {Repo: "octo-org/removed", Details: &d},
		}})))
		// It isn't a change of the user
		b := decode[treehubv1.Bookmark](t, e.do("PUT", path, token, ""), http.StatusOK)
		if b.GetDetails() != details(c[1]) || b.Version != 1 {
			t.Fatalf("bookmark = %+v", b)
		}
	}
	if n := e.count("SELECT COUNT(*) FROM bookmarks WHERE details IS NOT NULL"); n != 1 {
		t.Fatalf("%d bookmarks with details", n)
	}
	for _, body := range []string{`{"items":[null]}`, `{"items":[{"repo":"octo-org/tools"}]}`, `{"items":[{"repo":"tools","details":"{}"}]}`} {
		wantError(t, e.do("POST", "/api/bookmarks/details", token, body), http.StatusBadRequest, "invalid_body")
	}
}
