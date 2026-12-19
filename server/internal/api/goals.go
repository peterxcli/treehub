package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	treehubv1 "github.com/peterxcli/treehub/server/gen/go/treehub/v1"
	"github.com/peterxcli/treehub/server/internal/db"
)

// The goals are a plan of the user for a stretch of time: how many pull requests
// to get merged and to review in each of its phases, and what to get done by
// then. The extension reads on GitHub how far they are, and saves it here. The
// server keeps both as JSON, without looking into them. So it does the issues
// in Apache's Jira that the plan links to, which the extension reads there.

const (
	maxGoalsPlan     = 32 << 10  // bytes
	maxGoalsProgress = 128 << 10 // bytes
	maxGoalIssues    = 50
	maxIssueState    = 1 << 10 // bytes
	maxIssueKey      = 64
	maxIssuesBody    = maxGoalIssues * (2*maxIssueState + 2*maxIssueKey + 64)
)

// goalsOf answers the goals of a user with the issues of their plan.
func (s *Server) goalsOf(ctx context.Context, g db.Goal) (*treehubv1.Goals, error) {
	rows, err := s.Q.ListGoalIssues(ctx, g.Login)
	if err != nil {
		return nil, err
	}
	issues := make([]*treehubv1.GoalIssue, 0, len(rows))
	for _, row := range rows {
		issues = append(issues, &treehubv1.GoalIssue{Key: row.Key, State: row.State})
	}
	return &treehubv1.Goals{
		Plan: &g.Plan, Version: int32(g.Version), Progress: g.Progress, CheckedAt: g.CheckedAt,
		Issues: issues, IssuesVersion: int32(g.IssuesVersion), IssuesCheckedAt: g.IssuesCheckedAt,
	}, nil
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
	return s.goalsOf(r.Context(), g)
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
	return s.goalsOf(r.Context(), g)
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

// A pull of the issues is saved like one of the queue (see updates.go), by
// these statements in one transaction. The first two only change the issues if
// they still are at the version of the pull: one saves those that were read,
// the other removes those the plan doesn't link to anymore. The last one moves
// the issues to the next version, and returns no row if they weren't at that
// one, or if the plan is gone.
const saveIssuesQuery = `INSERT INTO goal_issues (login, key, state)
SELECT ?2, j.value ->> '$.key', j.value ->> '$.state' FROM json_each(?1) AS j
WHERE (SELECT issues_version FROM goals WHERE login = ?2) = ?3
ON CONFLICT (login, key) DO UPDATE SET state = excluded.state`

const dropIssuesQuery = `DELETE FROM goal_issues
WHERE login = ?2 AND key NOT IN (SELECT value FROM json_each(?1))
  AND (SELECT issues_version FROM goals WHERE login = ?2) = ?3`

const moveIssuesQuery = `UPDATE goals SET
  issues_version = issues_version + 1,
  issues_checked_at = COALESCE(MAX(issues_checked_at, ?1), ?1)
WHERE login = ?2 AND issues_version = ?3
RETURNING issues_version AS version`

// saveGoalIssues handles POST /api/goals/issues.
func (s *Server) saveGoalIssues(r *http.Request) (any, error) {
	u := userFrom(r.Context())
	var body treehubv1.SaveGoalIssuesRequest
	if err := readJSONUpTo(r, &body, maxIssuesBody); err != nil {
		return nil, badRequest("invalid_body", err)
	}
	if len(body.Keys) > maxGoalIssues || len(body.Items) > maxGoalIssues {
		return nil, badRequest("invalid_body", fmt.Errorf("at most %d issues", maxGoalIssues))
	}
	at, err := s.timeParam("checked_at", body.CheckedAt)
	if err != nil {
		return nil, err
	}
	for _, key := range body.Keys {
		if !validIssueKey(key) {
			return nil, badRequest("invalid_body", errors.New("expected the keys of the issues"))
		}
	}
	type savedIssue struct {
		Key   string `json:"key"`
		State string `json:"state"`
	}
	items := make([]savedIssue, 0, len(body.Items))
	for _, it := range body.Items {
		if it == nil || !validIssueKey(it.Key) || !isJSONObject(it.State, maxIssueState) {
			return nil, badRequest("invalid_body", fmt.Errorf("expected the key of each issue, and a JSON object of at most %d bytes", maxIssueState))
		}
		items = append(items, savedIssue{Key: it.Key, State: it.State})
	}
	read, err := json.Marshal(items)
	if err != nil {
		return nil, err
	}
	keys, err := json.Marshal(append([]string{}, body.Keys...))
	if err != nil {
		return nil, err
	}

	version := int64(body.Version)
	results, err := s.Transact(r.Context(), []db.Statement{
		{Query: saveIssuesQuery, Args: []any{string(read), u.Login, version}},
		{Query: dropIssuesQuery, Args: []any{string(keys), u.Login, version}},
		{Query: moveIssuesQuery, Args: []any{at, u.Login, version}},
	})
	if err != nil {
		return nil, err
	}
	var moved []struct{}
	if err := json.Unmarshal(results[len(results)-1], &moved); err != nil {
		return nil, err
	}
	if len(moved) == 0 {
		return nil, versionConflict()
	}
	return &treehubv1.OkResponse{Ok: true}, nil
}

// deleteGoals is idempotent: removing a missing plan succeeds.
func (s *Server) deleteGoals(r *http.Request) (any, error) {
	if err := s.Q.DeleteGoals(r.Context(), userFrom(r.Context()).Login); err != nil {
		return nil, err
	}
	return &treehubv1.OkResponse{Ok: true}, nil
}
