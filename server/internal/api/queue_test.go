package api

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	treehubv1 "github.com/peterxcli/treehub/server/gen/go/treehub/v1"
)

func TestQueue(t *testing.T) {
	e := newTestEnv(t, Config{})
	token := e.session("octocat", 1)
	const path = "/api/queue/Octo-Org/tools/42"

	item := decode[treehubv1.QueueItem](t, e.do("PUT", path, token, `{"title":"  Fix the tree  "}`), http.StatusOK)
	if item.Repo != "Octo-Org/tools" || item.Number != 42 || item.GetTitle() != "Fix the tree" || item.LastSeenAt != nil {
		t.Fatalf("item = %+v", item)
	}
	if _, err := time.Parse(time.RFC3339, item.AddedAt); err != nil {
		t.Fatalf("added_at = %q", item.AddedAt)
	}
	e.exec("UPDATE queue_items SET added_at = '2020-01-02T03:04:05Z'")

	// Queued already: it stays as it is.
	for _, body := range []string{"", "{}", `{"title":null}`, "  ", `{"title":"Other","note":"Other"}`} {
		got := decode[treehubv1.QueueItem](t, e.do("PUT", "/api/queue/octo-org/TOOLS/42", token, body), http.StatusOK)
		if got.GetTitle() != "Fix the tree" || got.Note != nil || got.AddedAt != "2020-01-02T03:04:05Z" || got.Version != 1 {
			t.Fatalf("body %q: item = %+v", body, got)
		}
	}
	if got := decode[treehubv1.QueueItem](t, e.do("PUT", "/api/queue/octo-org/tools/2", token, `{"title":"   "}`), http.StatusOK); got.Title != nil {
		t.Fatalf("title = %q", got.GetTitle())
	}
	wantOK(t, e.do("DELETE", "/api/queue/octo-org/tools/2", token, ""))
	// Titles are cut to 300 characters (not bytes).
	long := strings.Repeat("é", 400)
	got := decode[treehubv1.QueueItem](t, e.do("PUT", "/api/queue/octo-org/tools/3", token, `{"title":"`+long+`"}`), http.StatusOK)
	wantOK(t, e.do("DELETE", "/api/queue/octo-org/tools/3", token, ""))
	if utf8.RuneCountInString(got.GetTitle()) != 300 || got.GetTitle() != long[:600] {
		t.Fatalf("title has %d characters", utf8.RuneCountInString(got.GetTitle()))
	}
	if n := e.count("SELECT COUNT(*) FROM queue_items"); n != 1 {
		t.Fatalf("%d rows", n)
	}

	// Seen.
	seen := decode[treehubv1.QueueItem](t, e.do("POST", path+"/seen", token, ""), http.StatusOK)
	if seen.LastSeenAt == nil || seen.Number != 42 {
		t.Fatalf("seen = %+v", seen)
	}
	if _, err := time.Parse(time.RFC3339, seen.GetLastSeenAt()); err != nil {
		t.Fatalf("last_seen_at = %q", seen.GetLastSeenAt())
	}
	if again := decode[treehubv1.QueueItem](t, e.do("PUT", path, token, ""), http.StatusOK); again.GetLastSeenAt() != seen.GetLastSeenAt() {
		t.Fatal("PUT reset last_seen_at")
	}
	wantError(t, e.do("POST", "/api/queue/octo-org/tools/43/seen", token, ""), http.StatusNotFound, "not_found")
	wantError(t, e.do("POST", path+"/seen", e.session("hubot", 2), ""), http.StatusNotFound, "not_found")

	// Newest first, then delete (idempotent).
	decode[treehubv1.QueueItem](t, e.do("PUT", "/api/queue/octo-org/tools/1", token, ""), http.StatusOK)
	decode[treehubv1.QueueItem](t, e.do("PUT", "/api/queue/other/repo/2147483647", token, ""), http.StatusOK)
	if keys := e.queueKeys(token); !sameStrings(keys, []string{"other/repo#2147483647", "octo-org/tools#1", "Octo-Org/tools#42"}) {
		t.Fatalf("queue = %v", keys)
	}
	wantOK(t, e.do("DELETE", "/api/queue/octo-org/tools/42", token, ""))
	wantOK(t, e.do("DELETE", "/api/queue/octo-org/tools/42", token, ""))
	wantError(t, e.do("POST", path+"/seen", token, ""), http.StatusNotFound, "not_found")
	if keys := e.queueKeys(token); !sameStrings(keys, []string{"other/repo#2147483647", "octo-org/tools#1"}) {
		t.Fatalf("queue after delete = %v", keys)
	}
	if keys := e.queueKeys(e.session("hubot", 2)); len(keys) != 0 {
		t.Fatalf("hubot sees %v", keys)
	}
}

func TestQueueValidation(t *testing.T) {
	e := newTestEnv(t, Config{})
	token := e.session("octocat", 1)

	for _, number := range []string{"0", "-1", "+1", "01", "1.5", "1e3", "abc", "2147483648", "99999999999"} {
		for _, req := range [][2]string{
			{"PUT", "/api/queue/octo/repo/" + number},
			{"DELETE", "/api/queue/octo/repo/" + number},
			{"POST", "/api/queue/octo/repo/" + number + "/seen"},
			{"PATCH", "/api/queue/octo/repo/" + number},
			{"PUT", "/api/queue/octo/repo/" + number + "/finished"},
			{"DELETE", "/api/queue/octo/repo/" + number + "/finished"},
		} {
			wantError(t, e.do(req[0], req[1], token, ""), http.StatusBadRequest, "invalid_number")
		}
	}
	wantError(t, e.do("PUT", "/api/queue/octo_org/repo/1", token, ""), http.StatusBadRequest, "invalid_repo")
	wantError(t, e.do("POST", "/api/queue/octo/../1/seen", token, ""), http.StatusBadRequest, "invalid_repo")

	for _, body := range []string{"{", "[1]", `{"title":5}`, `"title"`} {
		wantError(t, e.do("PUT", "/api/queue/octo/repo/1", token, body), http.StatusBadRequest, "invalid_body")
	}
	req := httptest.NewRequest("PUT", "/api/queue/octo/repo/1", strings.NewReader(`{"title":"x"}`))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "text/plain")
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, req)
	wantError(t, rec, http.StatusBadRequest, "invalid_body")

	if n := e.count("SELECT COUNT(*) FROM queue_items"); n != 0 {
		t.Fatalf("invalid requests stored %d rows", n)
	}
}

func TestQueueLimit(t *testing.T) {
	e := newTestEnv(t, Config{MaxQueueItems: 2})
	token := e.session("octocat", 1)
	decode[treehubv1.QueueItem](t, e.do("PUT", "/api/queue/a/b/1", token, ""), http.StatusOK)
	decode[treehubv1.QueueItem](t, e.do("PUT", "/api/queue/a/b/2", token, ""), http.StatusOK)
	wantError(t, e.do("PUT", "/api/queue/a/b/3", token, `{"title":"three"}`), http.StatusConflict, "limit_reached")
	// Queueing again is not a new row.
	decode[treehubv1.QueueItem](t, e.do("PUT", "/api/queue/A/B/1", token, ""), http.StatusOK)
	wantOK(t, e.do("DELETE", "/api/queue/a/b/2", token, ""))
	decode[treehubv1.QueueItem](t, e.do("PUT", "/api/queue/a/b/3", token, ""), http.StatusOK)
	if keys := e.queueKeys(token); !sameStrings(keys, []string{"a/b#3", "a/b#1"}) {
		t.Fatalf("queue = %v", keys)
	}
}

func TestQueueFinished(t *testing.T) {
	e := newTestEnv(t, Config{})
	token := e.session("octocat", 1)
	const path = "/api/queue/octo-org/tools/42"
	const oid = "7eb73c20241465745ea97afd0f8baa13f7a5a6df"
	const now = `{"as_of":"2026-12-16T10:00:00Z"}`
	e.now = time.Date(2026, 12, 16, 10, 0, 0, 0, time.UTC)

	wantError(t, e.do("PUT", path+"/finished?version=1", token, now), http.StatusNotFound, "not_found")
	wantError(t, e.do("DELETE", path+"/finished?version=1", token, ""), http.StatusNotFound, "not_found")
	item := decode[treehubv1.QueueItem](t, e.do("PUT", path, token, `{"title":"Fix the tree","note":"Checksums"}`), http.StatusOK)
	if item.FinishedAt != nil || item.FinishedHeadOid != nil {
		t.Fatalf("new item is finished: %+v", item)
	}

	// Finished as of when the extension read it, whatever the offset and the case of the repository; now at the
	// latest. Finishing again replaces both.
	for i, c := range []struct{ body, at, oid string }{
		{`{"as_of":"2026-12-16T09:45:00.123Z","head_oid":"` + oid + `"}`, "2026-12-16T09:45:00.123Z", oid},
		{`{"as_of":"2026-12-16T17:45:00+08:00"}`, "2026-12-16T09:45:00.000Z", ""},
		{`{"as_of":"2026-12-16T10:00:01Z"}`, "2026-12-16T10:00:00.000Z", ""},
	} {
		got := decode[treehubv1.QueueItem](t, e.do("PUT", fmt.Sprintf("/api/queue/Octo-Org/Tools/42/finished?version=%d", i+1), token, c.body), http.StatusOK)
		if got.GetFinishedAt() != c.at || got.GetFinishedHeadOid() != c.oid || got.Repo != "octo-org/tools" {
			t.Fatalf("body %q: item = %+v", c.body, got)
		}
	}
	for _, body := range []string{"", `{"as_of":"yesterday"}`, `{"as_of":"2026-12-16T10:00:00Z","head_oid":"HEAD"}`,
		`{"as_of":"2026-12-16T10:00:00Z","head_oid":"` + strings.ToUpper(oid) + `"}`, "["} {
		wantError(t, e.do("PUT", path+"/finished?version=4", token, body), http.StatusBadRequest, "invalid_body")
	}

	// It stays finished when it is opened, or its note changes.
	decode[treehubv1.QueueItem](t, e.do("POST", path+"/seen", token, ""), http.StatusOK)
	decode[treehubv1.QueueItem](t, e.do("PATCH", path+"?version=5", token, `{"note":"Done"}`), http.StatusOK)
	list := decode[treehubv1.ListQueueResponse](t, e.do("GET", "/api/queue", token, ""), http.StatusOK)
	if len(list.Items) != 1 || list.Items[0].GetFinishedAt() != "2026-12-16T10:00:00.000Z" {
		t.Fatalf("queue = %+v", list.Items)
	}
	// The queue of another user is theirs.
	wantError(t, e.do("DELETE", path+"/finished?version=6", e.session("hubot", 2), ""), http.StatusNotFound, "not_found")

	// Back to review, with everything else kept.
	got := decode[treehubv1.QueueItem](t, e.do("DELETE", path+"/finished?version=6", token, ""), http.StatusOK)
	if got.FinishedAt != nil || got.FinishedHeadOid != nil || got.GetTitle() != "Fix the tree" || got.GetNote() != "Done" || got.LastSeenAt == nil {
		t.Fatalf("item = %+v", got)
	}
}
