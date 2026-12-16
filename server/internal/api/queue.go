package api

import (
	"database/sql"
	"errors"
	"fmt"
	"net/http"

	treehubv1 "github.com/peterxcli/treehub/server/gen/go/treehub/v1"
	"github.com/peterxcli/treehub/server/internal/db"
)

// The review queue: which pull requests are queued, with the user's note, when
// each was last opened, whether the user finished reviewing it, and its title
// and state on GitHub, which the extension reads and saves (see updates.go).

func (s *Server) listQueue(r *http.Request) (any, error) {
	// The version was read with the user, before the items: if a pull is saved in
	// between, they are newer than the version, which can only be refused then.
	u := userFrom(r.Context())
	rows, err := s.Q.ListQueueItems(r.Context(), u.Login)
	if err != nil {
		return nil, err
	}
	res := &treehubv1.ListQueueResponse{
		Items: make([]*treehubv1.QueueItem, 0, len(rows)), Version: int32(u.QueueVersion), CheckedAt: u.QueueCheckedAt,
	}
	for _, q := range rows {
		res.Items = append(res.Items, queueItemProto(q))
	}
	return res, nil
}

// queueKey reads owner/name/number from the path.
func queueKey(r *http.Request) (repo string, number int64, err error) {
	if repo, err = repoParam(r); err != nil {
		return "", 0, err
	}
	if number, err = numberParam(r); err != nil {
		return "", 0, err
	}
	return repo, number, nil
}

// missedQueueItem is why a change of a queued pull request matched no row: it
// isn't queued, or another browser changed it meanwhile.
func (s *Server) missedQueueItem(r *http.Request, login, repo string, number int64) error {
	current, err := s.Q.GetQueueItem(r.Context(), db.GetQueueItemParams{Login: login, Repo: repo, Number: number})
	if errors.Is(err, sql.ErrNoRows) {
		return notFound(errors.New("pull request is not in the review queue"))
	}
	if err != nil {
		return err
	}
	conflict := versionConflict()
	conflict.QueueItem = queueItemProto(current)
	return conflict
}

// putQueueItem queues a pull request. One that is queued already stays as it is.
func (s *Server) putQueueItem(r *http.Request) (any, error) {
	u := userFrom(r.Context())
	repo, number, err := queueKey(r)
	if err != nil {
		return nil, err
	}
	var body treehubv1.PutQueueItemRequest
	if err := readJSON(r, &body); err != nil {
		return nil, badRequest("invalid_body", err)
	}
	note, err := noteParam(body.Note)
	if err != nil {
		return nil, err
	}
	var title *string
	if body.Title != nil {
		title = normalizeTitle(*body.Title)
	}
	ctx := r.Context()
	key := db.GetQueueItemParams{Login: u.Login, Repo: repo, Number: number}
	row, err := s.Q.GetQueueItem(ctx, key)
	if errors.Is(err, sql.ErrNoRows) {
		// Concurrent requests can overshoot the limit slightly
		n, err := s.Q.CountQueueItems(ctx, u.Login)
		if err != nil {
			return nil, err
		}
		if limit := s.Cfg.maxQueueItems(); n >= limit {
			return nil, limitReached(fmt.Errorf("at most %d queued pull requests per user", limit))
		}
		row, err = s.Q.InsertQueueItem(ctx, db.InsertQueueItemParams{
			Login: u.Login, Repo: repo, Number: number,
			Title: title, TitleTerms: terms(title), Note: note, NoteTerms: terms(note),
		})
		if errors.Is(err, sql.ErrNoRows) {
			// Another browser added it since
			row, err = s.Q.GetQueueItem(ctx, key)
		}
		if err != nil {
			return nil, err
		}
		return queueItemProto(row), nil
	}
	if err != nil {
		return nil, err
	}
	return queueItemProto(row), nil
}

// patchQueueItem replaces the note of a queued pull request.
func (s *Server) patchQueueItem(r *http.Request) (any, error) {
	u := userFrom(r.Context())
	repo, number, err := queueKey(r)
	if err != nil {
		return nil, err
	}
	note, version, err := patchParams(r)
	if err != nil {
		return nil, err
	}
	row, err := s.Q.SetQueueItemNote(r.Context(), db.SetQueueItemNoteParams{
		Note: note, NoteTerms: terms(note), Login: u.Login, Repo: repo, Number: number, Version: version,
	})
	if errors.Is(err, sql.ErrNoRows) {
		return nil, s.missedQueueItem(r, u.Login, repo, number)
	}
	if err != nil {
		return nil, err
	}
	return queueItemProto(row), nil
}

// deleteQueueItem is idempotent: removing a missing item succeeds.
func (s *Server) deleteQueueItem(r *http.Request) (any, error) {
	u := userFrom(r.Context())
	repo, number, err := queueKey(r)
	if err != nil {
		return nil, err
	}
	if err := s.Q.DeleteQueueItem(r.Context(), db.DeleteQueueItemParams{Login: u.Login, Repo: repo, Number: number}); err != nil {
		return nil, err
	}
	return &treehubv1.OkResponse{Ok: true}, nil
}

// markQueueItemSeen records that the user opened the pull request now.
func (s *Server) markQueueItemSeen(r *http.Request) (any, error) {
	u := userFrom(r.Context())
	repo, number, err := queueKey(r)
	if err != nil {
		return nil, err
	}
	row, err := s.Q.MarkQueueItemSeen(r.Context(), db.MarkQueueItemSeenParams{Login: u.Login, Repo: repo, Number: number})
	if errors.Is(err, sql.ErrNoRows) {
		return nil, notFound(errors.New("pull request is not in the review queue"))
	}
	if err != nil {
		return nil, err
	}
	return queueItemProto(row), nil
}

// finishQueueItem records that the user finished reviewing the pull request,
// knowing what the body says. Finishing it again replaces what they knew.
func (s *Server) finishQueueItem(r *http.Request) (any, error) {
	u := userFrom(r.Context())
	repo, number, err := queueKey(r)
	if err != nil {
		return nil, err
	}
	var body treehubv1.FinishQueueItemRequest
	if err := readJSON(r, &body); err != nil {
		return nil, badRequest("invalid_body", err)
	}
	at, err := s.timeParam("as_of", body.AsOf)
	if err != nil {
		return nil, err
	}
	version, err := versionParam(r)
	if err != nil {
		return nil, err
	}
	if body.HeadOid != nil && !validOid(*body.HeadOid) {
		return nil, badRequest("invalid_body", errors.New("head_oid must be the hash of a commit"))
	}
	row, err := s.Q.FinishQueueItem(r.Context(), db.FinishQueueItemParams{
		FinishedAt: &at, FinishedHeadOid: body.HeadOid,
		Login: u.Login, Repo: repo, Number: number, Version: version,
	})
	if errors.Is(err, sql.ErrNoRows) {
		return nil, s.missedQueueItem(r, u.Login, repo, number)
	}
	if err != nil {
		return nil, err
	}
	return queueItemProto(row), nil
}

// unfinishQueueItem puts a finished pull request back to review (idempotent).
func (s *Server) unfinishQueueItem(r *http.Request) (any, error) {
	u := userFrom(r.Context())
	repo, number, err := queueKey(r)
	if err != nil {
		return nil, err
	}
	version, err := versionParam(r)
	if err != nil {
		return nil, err
	}
	row, err := s.Q.UnfinishQueueItem(r.Context(), db.UnfinishQueueItemParams{Login: u.Login, Repo: repo, Number: number, Version: version})
	if errors.Is(err, sql.ErrNoRows) {
		return nil, s.missedQueueItem(r, u.Login, repo, number)
	}
	if err != nil {
		return nil, err
	}
	return queueItemProto(row), nil
}
