package api

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	treehubv1 "github.com/peterxcli/treehub/server/gen/go/treehub/v1"
	"github.com/peterxcli/treehub/server/internal/db"
)

// The activity is what the user did on GitHub, day by day, and the reviews
// asked of them. The extension reads it on GitHub and saves it here; the server
// keeps each item as JSON, without looking into it, for a year.

const (
	defaultActivityPageSize = 100
	maxActivityPageSize     = 300
	maxActivityBatch        = 50
	maxActivityDetails      = 4 << 10 // bytes
	maxActivityIDLength     = 100
	// The details are a string in the JSON of the request: escaped, at most twice as long
	maxActivityBody   = maxActivityBatch * (2*maxActivityDetails + 256)
	activityRetention = 365 * 24 * time.Hour
)

// savedActivity is an item of saveActivityQuery, which takes them as one JSON
// parameter: D1 limits the statements of a request.
type savedActivity struct {
	ID      string `json:"id"`
	At      string `json:"at"`
	Details string `json:"details"`
}

// An item saved already stays as it is: the same thing, read again on GitHub.
// What happened before the user cleared or resumed the activity stays out.
const saveActivityQuery = `INSERT OR IGNORE INTO activity (login, id, at, details)
SELECT ?2, j.value ->> '$.id', j.value ->> '$.at', j.value ->> '$.details' FROM json_each(?1) AS j
WHERE j.value ->> '$.at' >= COALESCE((SELECT activity_from FROM users WHERE login = ?2), '')`

const pruneActivityQuery = `DELETE FROM activity WHERE login = ?1 AND at < ?2`

// Keeps the user's ?2 latest rows.
const trimActivityQuery = `DELETE FROM activity WHERE rowid IN (
  SELECT a.rowid FROM activity AS a WHERE a.login = ?1
  ORDER BY a.at DESC, a.id DESC
  LIMIT -1 OFFSET ?2
)`

const returningActivityStatus = ` RETURNING activity_checked_at, activity_from, activity_paused`

// The position never goes back; a NULL one keeps it.
const moveActivityQuery = `UPDATE users SET
  activity_checked_at = COALESCE(MAX(activity_checked_at, ?2), ?2, activity_checked_at)
WHERE login = ?1` + returningActivityStatus

const clearActivityQuery = `DELETE FROM activity WHERE login = ?1`

// Cleared (?2 is now): what GitHub still tells of before isn't saved again.
const restartActivityQuery = `UPDATE users SET activity_from = ?2 WHERE login = ?1` + returningActivityStatus

// Resumed (?3 is now): what happened meanwhile stays out.
const pauseActivityQuery = `UPDATE users SET
  activity_from = CASE WHEN activity_paused <> 0 AND ?2 = 0 THEN ?3 ELSE activity_from END,
  activity_paused = ?2
WHERE login = ?1` + returningActivityStatus

func validActivityID(s string) bool {
	if len(s) < 1 || len(s) > maxActivityIDLength {
		return false
	}
	for i := 0; i < len(s); i++ {
		if c := s[i]; !isAlnum(c) && !strings.ContainsRune(":_-=.", rune(c)) {
			return false
		}
	}
	return true
}

func activityStatusOf(u *db.User) *treehubv1.ActivityStatus {
	return &treehubv1.ActivityStatus{CheckedAt: u.ActivityCheckedAt, From: u.ActivityFrom, Paused: u.ActivityPaused != 0}
}

// changeActivity runs the statements in one transaction and returns the status
// that the last one returns (returningActivityStatus).
func (s *Server) changeActivity(r *http.Request, statements ...db.Statement) (*treehubv1.ActivityStatus, error) {
	results, err := s.Transact(r.Context(), statements)
	if err != nil {
		return nil, err
	}
	var rows []struct {
		CheckedAt *string `json:"activity_checked_at"`
		From      *string `json:"activity_from"`
		Paused    int64   `json:"activity_paused"`
	}
	if err := json.Unmarshal(results[len(results)-1], &rows); err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, errors.New("activity: no such user")
	}
	return &treehubv1.ActivityStatus{CheckedAt: rows[0].CheckedAt, From: rows[0].From, Paused: rows[0].Paused != 0}, nil
}

// listActivity handles GET /api/activity?limit=&cursor=: one page, the latest
// first, paged by keyset like the history.
func (s *Server) listActivity(r *http.Request) (any, error) {
	u := userFrom(r.Context())
	q := r.URL.Query()
	pageSize := int64(defaultActivityPageSize)
	if v := q.Get("limit"); v != "" {
		n, ok := parsePositive(v)
		if !ok || n > maxActivityPageSize {
			return nil, badRequest("invalid_request", fmt.Errorf("limit must be between 1 and %d", maxActivityPageSize))
		}
		pageSize = n
	}
	res := &treehubv1.ListActivityResponse{Status: activityStatusOf(u)}
	add := func(id, at, details string) {
		res.Items = append(res.Items, &treehubv1.ActivityItem{Id: id, At: at, Details: details})
	}
	ctx := r.Context()
	// One row more than the page tells whether another page follows.
	if c := q.Get("cursor"); c == "" {
		rows, err := s.Q.ListActivity(ctx, db.ListActivityParams{Login: u.Login, PageSize: pageSize + 1})
		if err != nil {
			return nil, err
		}
		for _, row := range rows {
			add(row.ID, row.At, row.Details)
		}
	} else {
		at, id, ok := parseActivityCursor(c)
		if !ok {
			return nil, badRequest("invalid_request", errors.New("malformed cursor"))
		}
		rows, err := s.Q.ListActivityAfter(ctx, db.ListActivityAfterParams{Login: u.Login, AfterAt: at, AfterID: id, PageSize: pageSize + 1})
		if err != nil {
			return nil, err
		}
		for _, row := range rows {
			add(row.ID, row.At, row.Details)
		}
	}
	if int64(len(res.Items)) > pageSize {
		res.Items = res.Items[:pageSize]
		last := res.Items[len(res.Items)-1]
		next := base64.RawURLEncoding.EncodeToString([]byte(last.At + " " + last.Id))
		res.NextCursor = &next
	}
	return res, nil
}

// parseActivityCursor accepts base64url("<at> <id>"), as listActivity makes it.
func parseActivityCursor(s string) (at, id string, ok bool) {
	raw, err := base64.RawURLEncoding.Strict().DecodeString(s)
	if err != nil {
		return "", "", false
	}
	at, id, found := strings.Cut(string(raw), " ")
	// Compared as text in SQL, so it must be spelled like historyTime writes it.
	if t, err := time.Parse(historyTimeLayout, at); !found || err != nil || historyTime(t) != at {
		return "", "", false
	}
	return at, id, validActivityID(id)
}

// saveActivity handles POST /api/activity: the items, and how far they go, all
// at once. Nothing is saved while the activity is paused.
func (s *Server) saveActivity(r *http.Request) (any, error) {
	u := userFrom(r.Context())
	var body treehubv1.SaveActivityRequest
	if err := readJSONUpTo(r, &body, maxActivityBody); err != nil {
		return nil, badRequest("invalid_body", err)
	}
	if len(body.Items) > maxActivityBatch {
		return nil, badRequest("invalid_body", fmt.Errorf("at most %d items", maxActivityBatch))
	}
	var checkedAt any
	if body.CheckedAt != nil {
		at, err := s.timeParam("checked_at", *body.CheckedAt)
		if err != nil {
			return nil, err
		}
		checkedAt = at
	}
	items := make([]savedActivity, 0, len(body.Items))
	for _, it := range body.Items {
		if it == nil || !validActivityID(it.Id) {
			return nil, badRequest("invalid_body", errors.New("expected the id of each item"))
		}
		at, err := s.timeParam("at", it.At)
		if err != nil {
			return nil, err
		}
		if d := it.Details; len(d) > maxActivityDetails || len(d) < 2 || d[0] != '{' || !json.Valid([]byte(d)) {
			return nil, badRequest("invalid_body", fmt.Errorf("expected a JSON object of at most %d bytes for each item", maxActivityDetails))
		}
		items = append(items, savedActivity{ID: it.Id, At: at, Details: it.Details})
	}
	if u.ActivityPaused != 0 {
		return activityStatusOf(u), nil
	}

	var statements []db.Statement
	if len(items) > 0 {
		param, err := json.Marshal(items)
		if err != nil {
			return nil, err
		}
		statements = append(statements,
			db.Statement{Query: saveActivityQuery, Args: []any{string(param), u.Login}},
			db.Statement{Query: pruneActivityQuery, Args: []any{u.Login, historyTime(s.now().Add(-activityRetention))}},
			db.Statement{Query: trimActivityQuery, Args: []any{u.Login, s.Cfg.maxActivityItems()}},
		)
	}
	return s.changeActivity(r, append(statements, db.Statement{Query: moveActivityQuery, Args: []any{u.Login, checkedAt}})...)
}

// clearActivity handles DELETE /api/activity: deletes all of the user's
// activity, for good.
func (s *Server) clearActivity(r *http.Request) (any, error) {
	u := userFrom(r.Context())
	return s.changeActivity(r,
		db.Statement{Query: clearActivityQuery, Args: []any{u.Login}},
		db.Statement{Query: restartActivityQuery, Args: []any{u.Login, historyTime(s.now())}},
	)
}

func (s *Server) getActivityStatus(r *http.Request) (any, error) {
	return activityStatusOf(userFrom(r.Context())), nil
}

// putActivityStatus pauses or resumes the activity.
func (s *Server) putActivityStatus(r *http.Request) (any, error) {
	u := userFrom(r.Context())
	var body treehubv1.ActivityStatus
	if err := readJSON(r, &body); err != nil {
		return nil, badRequest("invalid_body", err)
	}
	paused := 0
	if body.Paused {
		paused = 1
	}
	return s.changeActivity(r, db.Statement{Query: pauseActivityQuery, Args: []any{u.Login, paused, historyTime(s.now())}})
}
