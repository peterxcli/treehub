package api

import (
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"testing"

	treehubv1 "github.com/peterxcli/treehub/server/gen/go/treehub/v1"
)

// Two browsers change the notes of the same items, each from the version it knows.
func TestNotes(t *testing.T) {
	e := newTestEnv(t, Config{})
	token := e.session("octocat", 1)
	for _, path := range []string{"/api/bookmarks/apache/ratis", "/api/queue/apache/ozone/11302"} {
		type item struct {
			Note    *string
			Version int
		}
		saved := func(method, target, body string) string {
			t.Helper()
			it := decode[item](t, e.do(method, target, token, body), http.StatusOK)
			if it.Note == nil {
				return fmt.Sprintf("%d none", it.Version)
			}
			return fmt.Sprintf("%d %s", it.Version, *it.Note)
		}
		at := func(version int) string { return fmt.Sprintf("%s?version=%d", path, version) }
		want := func(got, want string) {
			t.Helper()
			if got != want {
				t.Fatalf("%s: %q, want %q", path, got, want)
			}
		}

		// Not there, then added with a note: adding it again changes nothing
		wantError(t, e.do("PATCH", at(1), token, `{"note":"x"}`), http.StatusNotFound, "not_found")
		want(saved("PUT", path, `{"note":"  Raft library  "}`), "1 Raft library")
		want(saved("PUT", path, `{"note":"Other"}`), "1 Raft library")

		want(saved("PATCH", at(1), `{"note":"Look again"}`), "2 Look again")
		// From another version: refused, with the item as it is
		for _, version := range []int{0, 1, 3} {
			c := wantError(t, e.do("PATCH", at(version), token, `{"note":"Lost"}`), http.StatusConflict, "version_conflict")
			note, current := c.Bookmark.GetNote(), c.Bookmark.GetVersion()
			if c.QueueItem != nil {
				note, current = c.QueueItem.GetNote(), c.QueueItem.Version
			}
			if note != "Look again" || current != 2 || (c.Bookmark == nil) == (c.QueueItem == nil) {
				t.Fatalf("%s from version %d: %+v", path, version, c)
			}
		}
		for _, version := range []string{"", "?version=", "?version=x", "?version=-1"} {
			wantError(t, e.do("PATCH", path+version, token, `{"note":"x"}`), http.StatusBadRequest, "invalid_request")
		}

		long := strings.Repeat("é", 2000)
		wantError(t, e.do("PATCH", at(2), token, `{"note":"`+long+`é"}`), http.StatusBadRequest, "invalid_note")
		want(saved("PATCH", at(2), `{"note":"`+long+`"}`), "3 "+long)
		want(saved("PATCH", at(3), `{"note":"   "}`), "4 none")
		wantError(t, e.do("PATCH", at(4), "", `{"note":"x"}`), http.StatusUnauthorized, "login_required")
		wantOK(t, e.do("DELETE", path, token, ""))
	}

	// Every change of the user counts, whatever it is; a visit doesn't need the version
	const path = "/api/queue/apache/ozone/11302"
	decode[treehubv1.QueueItem](t, e.do("PUT", path, token, ""), http.StatusOK)
	if q := decode[treehubv1.QueueItem](t, e.do("POST", path+"/seen", token, ""), http.StatusOK); q.Version != 2 {
		t.Fatalf("seen = %+v", q)
	}
	for _, c := range [][2]string{{"PATCH", "?version=1"}, {"PUT", "/finished?version=1"}, {"DELETE", "/finished?version=1"}} {
		wantError(t, e.do(c[0], path+c[1], token, `{"note":"x","as_of":"2026-12-16T10:00:00Z"}`), http.StatusConflict, "version_conflict")
	}
}

func TestSearch(t *testing.T) {
	e := newTestEnv(t, Config{})
	token := e.session("octocat", 1)
	put := func(path, body string) {
		t.Helper()
		if rec := e.do("PUT", path, token, body); rec.Code != http.StatusOK {
			t.Fatalf("PUT %s: %d %s", path, rec.Code, rec.Body)
		}
	}
	put("/api/queue/apache/ozone/11302", `{"title":"Refactor streaming block reads","note":"Check the checksum verification before merging"}`)
	put("/api/queue/apache/ozone/11314", `{"title":"Add lock-free StreamBlock pread"}`)
	put("/api/bookmarks/apache/ratis", `{"note":"Raft library, 這個需要再看一次"}`)
	put("/api/bookmarks/apache/checksum-tools", "")
	search := func(token, q string) []*treehubv1.SearchResult {
		t.Helper()
		res := decode[treehubv1.SearchResponse](t, e.do("GET", "/api/search?q="+url.QueryEscape(q), token, ""), http.StatusOK)
		return res.Results
	}
	keys := func(results []*treehubv1.SearchResult) string {
		var k []string
		for _, r := range results {
			if r.Number != 0 {
				k = append(k, r.Kind+":"+r.Repo+"#"+strconv.Itoa(int(r.Number)))
			} else {
				k = append(k, r.Kind+":"+r.Repo)
			}
		}
		return strings.Join(k, " ")
	}

	// In a note, a title, a repository: the note counts most
	r := search(token, "checksum")
	if keys(r) != "queue:apache/ozone#11302 bookmark:apache/checksum-tools" {
		t.Fatalf("checksum: %s", keys(r))
	}
	if !strings.Contains(r[0].GetNoteMatch(), "\x02checksum\x03") || r[0].GetTitleMatch() != "Refactor streaming block reads" ||
		r[1].RepoMatch != "apache/\x02checksum\x03-tools" || r[1].TitleMatch != nil || r[1].NoteMatch != nil {
		t.Fatalf("matches: %+v / %+v", r[0], r[1])
	}
	// Other forms of the words (stemming), the start of the last one (searching while typing), all of them (in any
	// order here)
	sorted := func(k string) string {
		parts := strings.Fields(k)
		sort.Strings(parts)
		return strings.Join(parts, " ")
	}
	for q, want := range map[string]string{
		"checksums":            "queue:apache/ozone#11302 bookmark:apache/checksum-tools",
		"verif":                "queue:apache/ozone#11302",
		"stream":               "queue:apache/ozone#11302 queue:apache/ozone#11314",
		"streaming refactor":   "queue:apache/ozone#11302",
		"streaming lock":       "",
		"lock-free":            "queue:apache/ozone#11314",
		"apache/ratis":         "bookmark:apache/ratis",
		"RAFT":                 "bookmark:apache/ratis",
		"需要":                   "bookmark:apache/ratis",
		"再看":                   "bookmark:apache/ratis",
		"看再":                   "",
		"library 一次":           "bookmark:apache/ratis",
		"":                     "",
		"  !!! ":               "",
		`"`:                    "",
		`"checksum`:            "queue:apache/ozone#11302 bookmark:apache/checksum-tools",
		"NOT":                  "",
		"checksum OR":          "",
		"note:checksum":        "",
		"-checksum":            "queue:apache/ozone#11302 bookmark:apache/checksum-tools",
		"^checksum (verif":     "queue:apache/ozone#11302",
		"checksum*":            "queue:apache/ozone#11302 bookmark:apache/checksum-tools",
		"NEAR(checksum merge)": "",
	} {
		if got := keys(search(token, q)); sorted(got) != sorted(want) {
			t.Errorf("%q: %q, want %q", q, got, want)
		}
	}
	if m := search(token, "需要")[0].GetNoteMatch(); strings.Contains(m, zeroWidthSpace) || !strings.Contains(m, "\x02") ||
		strings.ReplaceAll(strings.ReplaceAll(m, "\x02", ""), "\x03", "") != "Raft library, 這個需要再看一次" {
		t.Fatalf("note match = %q", m)
	}

	// Another user doesn't find them
	if got := search(e.session("monalisa", 2), "checksum"); len(got) != 0 {
		t.Fatalf("monalisa: %s", keys(got))
	}
	// A renamed GitHub account keeps its search
	renamed := e.session("octocat-renamed", 1)
	if got := keys(search(renamed, "raft")); got != "bookmark:apache/ratis" {
		t.Fatalf("renamed: %q", got)
	}
	// Changes and removals show at once
	if rec := e.do("PATCH", "/api/queue/apache/ozone/11314?version=1", renamed, `{"note":"Benchmark the checksum path"}`); rec.Code != http.StatusOK {
		t.Fatalf("PATCH: %d %s", rec.Code, rec.Body)
	}
	if got := keys(search(renamed, "checksum")); !strings.Contains(got, "11314") {
		t.Fatalf("after a note: %q", got)
	}
	if rec := e.do("POST", "/api/queue/updates", renamed,
		`{"version":0,"items":[{"repo":"apache/ozone","number":11314,"state":"{}","title":"Positional reads without locks"}]}`); rec.Code != http.StatusOK {
		t.Fatalf("updates: %d %s", rec.Code, rec.Body)
	}
	if got := keys(search(renamed, "positional")); got != "queue:apache/ozone#11314" {
		t.Fatalf("after a new title: %q", got)
	}
	if got := keys(search(renamed, "StreamBlock")); got != "" {
		t.Fatalf("the old title: %q", got)
	}
	wantOK(t, e.do("DELETE", "/api/queue/apache/ozone/11302", renamed, ""))
	if got := keys(search(renamed, "verification")); got != "" {
		t.Fatalf("after removing: %q", got)
	}
	// Deleting the account empties its part of the index
	wantOK(t, e.do("DELETE", "/api/me", renamed, ""))
	if n := e.count("SELECT COUNT(*) FROM search_keys"); n != 0 {
		t.Fatalf("%d keys left", n)
	}
	if n := e.count("SELECT COUNT(*) FROM search_index"); n != 0 {
		t.Fatalf("%d rows left in the index", n)
	}

	wantError(t, e.do("GET", "/api/search?q=raft", renamed, ""), http.StatusUnauthorized, "login_required")
	other := e.session("hubot", 3)
	wantError(t, e.do("GET", "/api/search?q=x&limit=51", other, ""), http.StatusBadRequest, "invalid_request")
	wantError(t, e.do("GET", "/api/search?q="+strings.Repeat("x", 201), other, ""), http.StatusBadRequest, "invalid_request")
	wantError(t, e.do("GET", "/api/search?q=x", "", ""), http.StatusUnauthorized, "login_required")
}

func TestFTSQuery(t *testing.T) {
	for in, want := range map[string]string{
		"checksum":        `"checksum"*`,
		"check the sum":   `"check" "the" "sum"*`,
		`say "hi"`:        `"say" """hi"""*`,
		"需要":              "\"​需​​要​\"*",
		"PR需要":            "\"PR​需​​要​\"*",
		"  -- !! ":        "",
		"a-b":             `"a-b"*`,
		"OR NOT":          `"OR" "NOT"*`,
		"column:value ^x": `"column:value" "^x"*`,
	} {
		if got := ftsQuery(in); got != want {
			t.Errorf("ftsQuery(%q) = %q, want %q", in, got, want)
		}
	}
}
