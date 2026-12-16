package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	treehubv1 "github.com/peterxcli/treehub/server/gen/go/treehub/v1"
	"github.com/peterxcli/treehub/server/internal/db"
)

// What the extension reads on GitHub of the queued pull requests and the
// bookmarked repositories, saved for all the browsers of the user. The server
// keeps it as JSON, without looking into it.

const (
	maxSavedItems  = 20
	maxStateLength = 8 << 10 // bytes
	maxUpdatesBody = maxSavedItems * 2 * maxStateLength
)

// savedItem is an item of the statements below, which take them as one JSON
// parameter: D1 limits the statements of a request.
type savedItem struct {
	Repo       string  `json:"repo"`
	Number     int32   `json:"number"`
	State      string  `json:"state"`
	Title      *string `json:"title"`
	TitleTerms *string `json:"title_terms"`
}

// A pull is saved by these two statements in one transaction: the first only
// changes items if the queue still is at the version of the pull, the second
// moves the queue to the next one, and returns no row if it wasn't. Two browsers
// can't both save a pull made from the same version. A NULL title keeps the
// item's.
const saveStatesQuery = `UPDATE queue_items SET
  state = j.value ->> '$.state',
  title = COALESCE(j.value ->> '$.title', queue_items.title),
  title_terms = COALESCE(j.value ->> '$.title_terms', queue_items.title_terms)
FROM json_each(?1) AS j
WHERE queue_items.login = ?2 AND queue_items.repo = j.value ->> '$.repo' AND queue_items.number = j.value ->> '$.number'
  AND (SELECT queue_version FROM users WHERE login = ?2) = ?3`

const moveQueueQuery = `UPDATE users SET
  queue_version = queue_version + 1,
  queue_checked_at = COALESCE(MAX(queue_checked_at, ?1), ?1, queue_checked_at)
WHERE login = ?2 AND queue_version = ?3
RETURNING queue_version AS version, queue_checked_at AS checked_at`

// Not a pull of the queue: the latest read wins, whichever is saved last.
const saveDetailsQuery = `UPDATE bookmarks SET details = j.value ->> '$.state'
FROM json_each(?1) AS j
WHERE bookmarks.login = ?2 AND bookmarks.repo = j.value ->> '$.repo'
  AND (bookmarks.details IS NULL OR bookmarks.details ->> '$.fetchedAt' < j.value ->> '$.state' ->> '$.fetchedAt')`

func checkState(repo string, state *string) error {
	if !validRepo(repo) {
		return badRequest("invalid_body", errors.New("expected the repository of each item"))
	}
	if state == nil || len(*state) > maxStateLength || len(*state) < 2 || (*state)[0] != '{' || !json.Valid([]byte(*state)) {
		return badRequest("invalid_body", fmt.Errorf("expected a JSON object of at most %d bytes for each item", maxStateLength))
	}
	return nil
}

func validRepo(repo string) bool {
	for i := 0; i < len(repo); i++ {
		if repo[i] == '/' {
			return validLogin(repo[:i]) && validRepoName(repo[i+1:])
		}
	}
	return false
}

func tooManyItems() error {
	return badRequest("invalid_body", fmt.Errorf("at most %d items", maxSavedItems))
}

// saveQueueUpdates handles POST /api/queue/updates.
func (s *Server) saveQueueUpdates(r *http.Request) (any, error) {
	u := userFrom(r.Context())
	var body treehubv1.SaveQueueUpdatesRequest
	if err := readJSONUpTo(r, &body, maxUpdatesBody); err != nil {
		return nil, badRequest("invalid_body", err)
	}
	if len(body.Items) > maxSavedItems {
		return nil, tooManyItems()
	}
	var checkedAt any
	if body.CheckedAt != nil {
		at, err := s.timeParam("checked_at", *body.CheckedAt)
		if err != nil {
			return nil, err
		}
		checkedAt = at
	}
	items := make([]savedItem, 0, len(body.Items))
	for _, it := range body.Items {
		if it == nil || it.Number < 1 {
			return nil, badRequest("invalid_body", errors.New("expected the number of each item"))
		}
		if err := checkState(it.Repo, it.State); err != nil {
			return nil, err
		}
		item := savedItem{Repo: it.Repo, Number: it.Number, State: *it.State}
		if it.Title != nil {
			item.Title = normalizeTitle(*it.Title)
			item.TitleTerms = terms(item.Title)
		}
		items = append(items, item)
	}

	version := int64(body.Version)
	var statements []db.Statement
	if len(items) > 0 {
		param, err := json.Marshal(items)
		if err != nil {
			return nil, err
		}
		statements = append(statements, db.Statement{Query: saveStatesQuery, Args: []any{string(param), u.Login, version}})
	}
	statements = append(statements, db.Statement{Query: moveQueueQuery, Args: []any{checkedAt, u.Login, version}})
	results, err := s.Transact(r.Context(), statements)
	if err != nil {
		return nil, err
	}
	var moved []*treehubv1.SaveQueueUpdatesResponse
	if err := json.Unmarshal(results[len(results)-1], &moved); err != nil {
		return nil, err
	}
	if len(moved) == 0 {
		return nil, versionConflict()
	}
	return moved[0], nil
}

// saveBookmarkDetails handles POST /api/bookmarks/details.
func (s *Server) saveBookmarkDetails(r *http.Request) (any, error) {
	u := userFrom(r.Context())
	var body treehubv1.SaveBookmarkDetailsRequest
	if err := readJSONUpTo(r, &body, maxUpdatesBody); err != nil {
		return nil, badRequest("invalid_body", err)
	}
	if len(body.Items) > maxSavedItems {
		return nil, tooManyItems()
	}
	items := make([]savedItem, 0, len(body.Items))
	for _, it := range body.Items {
		if it == nil {
			return nil, badRequest("invalid_body", errors.New("expected items"))
		}
		if err := checkState(it.Repo, it.Details); err != nil {
			return nil, err
		}
		items = append(items, savedItem{Repo: it.Repo, State: *it.Details})
	}
	param, err := json.Marshal(items)
	if err != nil {
		return nil, err
	}
	if _, err := s.DB.ExecContext(r.Context(), saveDetailsQuery, string(param), u.Login); err != nil {
		return nil, err
	}
	return &treehubv1.OkResponse{Ok: true}, nil
}
