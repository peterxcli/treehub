package api

import (
	"context"
	"errors"
	"log"
	"net/http"

	treehubv1 "github.com/peterxcli/treehub/server/gen/go/treehub/v1"
)

// HTTPError is an error with a client-facing status and code. Anything else a
// handler returns is logged and answered with 500 "internal".
type HTTPError struct {
	Status int
	Code   string
	Cause  error // its text becomes ErrorResponse.message
	// The current item of a version conflict
	QueueItem *treehubv1.QueueItem
	Bookmark  *treehubv1.Bookmark
}

func (e *HTTPError) Error() string {
	if e.Cause != nil {
		return e.Code + ": " + e.Cause.Error()
	}
	return e.Code
}

func (e *HTTPError) Unwrap() error { return e.Cause }

func badRequest(code string, cause error) error {
	return &HTTPError{Status: http.StatusBadRequest, Code: code, Cause: cause}
}

func notFound(cause error) error {
	return &HTTPError{Status: http.StatusNotFound, Code: "not_found", Cause: cause}
}

func limitReached(cause error) error {
	return &HTTPError{Status: http.StatusConflict, Code: "limit_reached", Cause: cause}
}

// versionConflict refuses a change made from another version than the current
// one. For an item, the caller adds it as it is now.
func versionConflict() *HTTPError {
	return &HTTPError{Status: http.StatusConflict, Code: "version_conflict", Cause: errors.New("another browser made changes meanwhile")}
}

func jsonEndpoint(handler func(*http.Request) (any, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		// The document of the plan that the request changed something of, if the handler says so (tellRoom)
		var doc string
		body, err := handler(r.WithContext(context.WithValue(r.Context(), roomKey{}, &doc)))
		if err == nil {
			if doc != "" {
				w.Header().Set(goalsDocHeader, doc)
			}
			writeJSON(w, http.StatusOK, body)
			return
		}
		var httpErr *HTTPError
		if errors.As(err, &httpErr) {
			res := &treehubv1.ErrorResponse{Error: httpErr.Code, QueueItem: httpErr.QueueItem, Bookmark: httpErr.Bookmark}
			if httpErr.Cause != nil {
				message := httpErr.Cause.Error()
				res.Message = &message
			}
			writeJSON(w, httpErr.Status, res)
			return
		}
		log.Printf("%s %s failed: %v", r.Method, r.URL.Path, err)
		writeError(w, http.StatusInternalServerError, "internal", "")
	}
}
