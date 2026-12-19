package api

import (
	"database/sql"
	"errors"
	"fmt"
	"net/http"

	treehubv1 "github.com/peterxcli/treehub/server/gen/go/treehub/v1"
	"github.com/peterxcli/treehub/server/internal/db"
)

// The goals are a plan of the user for a stretch of time: how many pull requests
// to get merged and to review in each of its phases, and what to get done by
// then. The extension reads on GitHub how far they are, and saves it here. The
// server keeps both as JSON, without looking into them.

const (
	maxGoalsPlan     = 32 << 10  // bytes
	maxGoalsProgress = 128 << 10 // bytes
)

func goalsProto(g db.Goal) *treehubv1.Goals {
	return &treehubv1.Goals{Plan: &g.Plan, Version: int32(g.Version), Progress: g.Progress, CheckedAt: g.CheckedAt}
}

// getGoals handles GET /api/goals. Without a plan, the goals are empty.
func (s *Server) getGoals(r *http.Request) (any, error) {
	g, err := s.Q.GetGoals(r.Context(), userFrom(r.Context()).Login)
	if errors.Is(err, sql.ErrNoRows) {
		return &treehubv1.Goals{}, nil
	}
	if err != nil {
		return nil, err
	}
	return goalsProto(g), nil
}

// putGoals handles PUT /api/goals?version=: the plan, changed from that version
// of it, or the first one (version 0).
func (s *Server) putGoals(r *http.Request) (any, error) {
	u := userFrom(r.Context())
	var body treehubv1.PutGoalsRequest
	// The plan is a string in the JSON of the request: escaped, at most twice as long
	if err := readJSONUpTo(r, &body, 2*maxGoalsPlan+256); err != nil {
		return nil, badRequest("invalid_body", err)
	}
	if !isJSONObject(body.Plan, maxGoalsPlan) {
		return nil, badRequest("invalid_body", fmt.Errorf("expected the plan, a JSON object of at most %d bytes", maxGoalsPlan))
	}
	version, err := versionParam(r)
	if err != nil {
		return nil, err
	}
	var g db.Goal
	if version == 0 {
		g, err = s.Q.InsertGoals(r.Context(), db.InsertGoalsParams{Login: u.Login, Plan: body.Plan})
	} else {
		g, err = s.Q.SetGoalsPlan(r.Context(), db.SetGoalsPlanParams{Plan: body.Plan, Login: u.Login, Version: version})
	}
	if errors.Is(err, sql.ErrNoRows) {
		return nil, versionConflict()
	}
	if err != nil {
		return nil, err
	}
	return goalsProto(g), nil
}

// saveGoalsProgress handles PUT /api/goals/progress, and returns the goals as
// they are then: with what another browser read later, or without a plan if it
// was deleted meanwhile.
func (s *Server) saveGoalsProgress(r *http.Request) (any, error) {
	u := userFrom(r.Context())
	var body treehubv1.SaveGoalsProgressRequest
	if err := readJSONUpTo(r, &body, 2*maxGoalsProgress+256); err != nil {
		return nil, badRequest("invalid_body", err)
	}
	if !isJSONObject(body.Progress, maxGoalsProgress) {
		return nil, badRequest("invalid_body", fmt.Errorf("expected the progress, a JSON object of at most %d bytes", maxGoalsProgress))
	}
	at, err := s.timeParam("checked_at", body.CheckedAt)
	if err != nil {
		return nil, err
	}
	err = s.Q.SetGoalsProgress(r.Context(), db.SetGoalsProgressParams{Progress: &body.Progress, CheckedAt: &at, Login: u.Login})
	if err != nil {
		return nil, err
	}
	return s.getGoals(r)
}

// deleteGoals is idempotent: removing a missing plan succeeds.
func (s *Server) deleteGoals(r *http.Request) (any, error) {
	if err := s.Q.DeleteGoals(r.Context(), userFrom(r.Context()).Login); err != nil {
		return nil, err
	}
	return &treehubv1.OkResponse{Ok: true}, nil
}
