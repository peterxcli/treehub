package api

import (
	"database/sql"
	"errors"
	"fmt"
	"net/http"

	treehubv1 "github.com/peterxcli/treehub/server/gen/go/treehub/v1"
	"github.com/peterxcli/treehub/server/internal/db"
)

func (s *Server) listBookmarks(r *http.Request) (any, error) {
	u := userFrom(r.Context())
	rows, err := s.Q.ListBookmarks(r.Context(), u.Login)
	if err != nil {
		return nil, err
	}
	res := &treehubv1.ListBookmarksResponse{Bookmarks: make([]*treehubv1.Bookmark, 0, len(rows))}
	for _, b := range rows {
		res.Bookmarks = append(res.Bookmarks, bookmarkProto(b))
	}
	return res, nil
}

// putBookmark bookmarks a repository. One that is bookmarked already stays as it is.
func (s *Server) putBookmark(r *http.Request) (any, error) {
	u := userFrom(r.Context())
	repo, err := repoParam(r)
	if err != nil {
		return nil, err
	}
	var body treehubv1.PutBookmarkRequest
	if err := readJSON(r, &body); err != nil {
		return nil, badRequest("invalid_body", err)
	}
	note, err := noteParam(body.Note)
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	key := db.GetBookmarkParams{Login: u.Login, Repo: repo}
	b, err := s.Q.GetBookmark(ctx, key)
	if errors.Is(err, sql.ErrNoRows) {
		// Concurrent requests can overshoot the limit slightly
		n, err := s.Q.CountBookmarks(ctx, u.Login)
		if err != nil {
			return nil, err
		}
		if limit := s.Cfg.maxBookmarks(); n >= limit {
			return nil, limitReached(fmt.Errorf("at most %d bookmarks per user", limit))
		}
		b, err = s.Q.InsertBookmark(ctx, db.InsertBookmarkParams{Login: u.Login, Repo: repo, Note: note, NoteTerms: terms(note)})
		if errors.Is(err, sql.ErrNoRows) {
			// Another browser added it since
			b, err = s.Q.GetBookmark(ctx, key)
		}
		if err != nil {
			return nil, err
		}
		return bookmarkProto(b), nil
	}
	if err != nil {
		return nil, err
	}
	return bookmarkProto(b), nil
}

// patchBookmark replaces the note of a bookmark.
func (s *Server) patchBookmark(r *http.Request) (any, error) {
	u := userFrom(r.Context())
	repo, err := repoParam(r)
	if err != nil {
		return nil, err
	}
	note, version, err := patchParams(r)
	if err != nil {
		return nil, err
	}
	b, err := s.Q.SetBookmarkNote(r.Context(), db.SetBookmarkNoteParams{
		Note: note, NoteTerms: terms(note), Login: u.Login, Repo: repo, Version: version,
	})
	if errors.Is(err, sql.ErrNoRows) {
		return nil, s.missedBookmark(r, u.Login, repo)
	}
	if err != nil {
		return nil, err
	}
	return bookmarkProto(b), nil
}

// patchParams reads the note and the version of a PATCH.
func patchParams(r *http.Request) (note *string, version int64, err error) {
	var body treehubv1.PatchItemRequest
	if err := readJSON(r, &body); err != nil {
		return nil, 0, badRequest("invalid_body", err)
	}
	if note, err = noteParam(&body.Note); err != nil {
		return nil, 0, err
	}
	version, err = versionParam(r)
	return note, version, err
}

// missedBookmark is why a change of a bookmark matched no row: it was removed,
// or another browser changed it meanwhile.
func (s *Server) missedBookmark(r *http.Request, login, repo string) error {
	current, err := s.Q.GetBookmark(r.Context(), db.GetBookmarkParams{Login: login, Repo: repo})
	if errors.Is(err, sql.ErrNoRows) {
		return notFound(errors.New("repository is not bookmarked"))
	}
	if err != nil {
		return err
	}
	conflict := versionConflict()
	conflict.Bookmark = bookmarkProto(current)
	return conflict
}

// deleteBookmark is idempotent: removing a missing bookmark succeeds.
func (s *Server) deleteBookmark(r *http.Request) (any, error) {
	u := userFrom(r.Context())
	repo, err := repoParam(r)
	if err != nil {
		return nil, err
	}
	if err := s.Q.DeleteBookmark(r.Context(), db.DeleteBookmarkParams{Login: u.Login, Repo: repo}); err != nil {
		return nil, err
	}
	return &treehubv1.OkResponse{Ok: true}, nil
}
