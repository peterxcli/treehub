package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	treehubv1 "github.com/peterxcli/treehub/server/gen/go/treehub/v1"
	"github.com/peterxcli/treehub/server/internal/db"
)

// The goals are a plan of the user for a stretch of time: how many pull requests
// to get merged and to review in each of its phases, and what to get done by
// then. The extension reads on GitHub how far they are, and saves it here. The
// server keeps both as JSON, without looking into them. So it does the issues
// in Jira that the plan links to, which the extension reads there: in Apache's
// Jira, and on sites of Jira Cloud.
//
// What to get done in each phase is a document that the editors of the plan
// write together: the user in their browsers, and those they share the plan
// with. The Durable Object GoalsRoom (worker-shim) connects them and keeps the
// document (migrations/0009_goal_docs.sql). Here is who may be there
// (liveGoals), and the room is told when something of its plan changed
// (tellRoom).
//
// The sprint plans are another kind of plan (sprints.go), shared and with
// issues like this one: what both do the same way is here.

const (
	maxGoalsPlan     = 32 << 10  // bytes
	maxGoalsProgress = 128 << 10 // bytes
	maxGoalIssues    = 200
	maxIssueState    = 4 << 10 // bytes: an issue comes with the keys of its subtasks
	maxIssueKey      = 100     // with the site of its Jira
	maxIssuesRead    = 4 << 10 // bytes
	maxIssuesBody    = maxGoalIssues*(2*maxIssueState+2*maxIssueKey+64) + 2*maxIssuesRead
	maxGoalGuests    = 20
)

// goalsDocHeader names the document of the plan that a request changed
// something of, on its answer: the lists of the goals, or a sprint plan. It is
// for the Worker, which tells the room of this document and doesn't pass the
// header on.
const goalsDocHeader = "X-Goals-Doc"

type roomKey struct{}

// tellRoom has the answer to a request say that it changed something of the
// plan whose document is named doc (see jsonEndpoint). Only if it succeeds.
func tellRoom(r *http.Request, doc string) {
	if told, ok := r.Context().Value(roomKey{}).(*string); ok {
		*told = doc
	}
}

var errNoPlan = notFound(errors.New("no such plan"))

// planOf finds the plan a request is about: the user's own, or with ?of= the
// one of that user, if they share it with this one. Without such a plan, the
// error is sql.ErrNoRows: no plan, or one that isn't shared, which a request
// can't tell apart.
func (s *Server) planOf(r *http.Request) (g db.Goal, own bool, err error) {
	u := userFrom(r.Context())
	of := r.URL.Query().Get("of")
	if of == "" || strings.EqualFold(of, u.Login) {
		g, err = s.Q.GetGoals(r.Context(), u.Login)
		return g, true, err
	}
	g, err = s.Q.GetSharedGoals(r.Context(), db.GetSharedGoalsParams{Of: of, Guest: strings.ToLower(u.Login)})
	return g, false, err
}

// goalsOf answers the goals of a plan with its issues.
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
		Issues: issues, IssuesVersion: int32(g.IssuesVersion), IssuesRead: g.IssuesRead,
	}, nil
}

// myGoals answers the goals of the user: those of their plan g, if they have
// one, with who they share it with, and whose plans are shared with them.
func (s *Server) myGoals(ctx context.Context, login string, g *db.Goal) (*treehubv1.Goals, error) {
	goals := &treehubv1.Goals{}
	if g != nil {
		var err error
		if goals, err = s.goalsOf(ctx, *g); err != nil {
			return nil, err
		}
	}
	rows, err := s.Q.ListGoalSharing(ctx, db.ListGoalSharingParams{Login: login, Guest: strings.ToLower(login)})
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		if row.Login == login {
			goals.SharedWith = append(goals.SharedWith, row.Guest)
		} else {
			goals.Others = append(goals.Others, row.Login)
		}
	}
	return goals, nil
}

// getGoals handles GET /api/goals, and GET /api/goals?of= for the plan that
// another user shares. Without a plan of their own, the user's goals only say
// whose plans are shared with them.
func (s *Server) getGoals(r *http.Request) (any, error) {
	u := userFrom(r.Context())
	g, own, err := s.planOf(r)
	switch {
	case errors.Is(err, sql.ErrNoRows) && own:
		return s.myGoals(r.Context(), u.Login, nil)
	case errors.Is(err, sql.ErrNoRows):
		return nil, errNoPlan
	case err != nil:
		return nil, err
	case own:
		return s.myGoals(r.Context(), u.Login, &g)
	}
	return s.goalsOf(r.Context(), g)
}

// liveGoals handles GET /api/goals/live, also with ?of=: which lists the user
// may write, and as who. The Worker asks for each browser that connects to the
// room of these lists, so the answer is as the tables are now.
func (s *Server) liveGoals(r *http.Request) (any, error) {
	g, own, err := s.planOf(r)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errNoPlan
	}
	if err != nil {
		return nil, err
	}
	return &treehubv1.GoalsLive{Doc: g.Doc, Login: userFrom(r.Context()).Login, Owner: own}, nil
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
	tellRoom(r, g.Doc)
	return s.myGoals(r.Context(), u.Login, &g)
}

// planStatements are the statements that replace the guests of a plan and
// save a pull of its issues, for one kind of plan: the goals, or the sprint
// plans, which keep both in tables of the same shape. In each statement, ?2
// names the plan, and the last parameter is the login of who asks: nothing
// changes of a plan that isn't theirs, or is gone.
type planStatements struct {
	dropShares, saveShares             string
	saveIssues, dropIssues, moveIssues string
}

// statementsOf writes them for the plans of one table, with their issues and
// their guests in two others. In all three, the column `key` names a plan.
func statementsOf(plans, issues, shares, key string) planStatements {
	in := strings.NewReplacer("{plans}", plans, "{issues}", issues, "{shares}", shares, "{key}", key)
	return planStatements{
		dropShares: in.Replace(dropSharesQuery), saveShares: in.Replace(saveSharesQuery),
		saveIssues: in.Replace(saveIssuesQuery), dropIssues: in.Replace(dropIssuesQuery), moveIssues: in.Replace(moveIssuesQuery),
	}
}

var goalStatements = statementsOf("goals", "goal_issues", "goal_shares", "login")

// The guests of a plan are replaced by these statements in one transaction:
// those not in the list go, and the list is saved.
const dropSharesQuery = `DELETE FROM {shares}
WHERE {key} = ?2 AND guest NOT IN (SELECT value FROM json_each(?1))
  AND EXISTS (SELECT 1 FROM {plans} WHERE {key} = ?2 AND login = ?3)`

const saveSharesQuery = `INSERT INTO {shares} ({key}, guest)
SELECT ?2, value FROM json_each(?1) WHERE EXISTS (SELECT 1 FROM {plans} WHERE {key} = ?2 AND login = ?3)
ON CONFLICT ({key}, guest) DO NOTHING`

// saveShares replaces the guests of the user's plan that key names by those of
// the request: each once, as GitHub takes logins, the same in any case.
func (s *Server) saveShares(r *http.Request, q planStatements, key string) error {
	u := userFrom(r.Context())
	var body treehubv1.PutGoalSharesRequest
	if err := readJSON(r, &body); err != nil {
		return badRequest("invalid_body", err)
	}
	if len(body.Guests) > maxGoalGuests {
		return badRequest("invalid_body", fmt.Errorf("at most %d people", maxGoalGuests))
	}
	guests := []string{}
	seen := map[string]bool{}
	for _, guest := range body.Guests {
		guest = strings.ToLower(guest)
		if !validLogin(guest) || guest == strings.ToLower(u.Login) {
			return badRequest("invalid_body", errors.New("expected the logins on GitHub of other people"))
		}
		if !seen[guest] {
			seen[guest] = true
			guests = append(guests, guest)
		}
	}
	list, err := json.Marshal(guests)
	if err != nil {
		return err
	}
	_, err = s.Transact(r.Context(), []db.Statement{
		{Query: q.dropShares, Args: []any{string(list), key, u.Login}},
		{Query: q.saveShares, Args: []any{string(list), key, u.Login}},
	})
	return err
}

// putGoalShares handles PUT /api/goals/shares: who the user shares their plan
// with, from now on.
func (s *Server) putGoalShares(r *http.Request) (any, error) {
	u := userFrom(r.Context())
	if err := s.saveShares(r, goalStatements, u.Login); err != nil {
		return nil, err
	}
	g, err := s.Q.GetGoals(r.Context(), u.Login)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errNoPlan
	}
	if err != nil {
		return nil, err
	}
	tellRoom(r, g.Doc)
	return s.myGoals(r.Context(), u.Login, &g)
}

// readProgress reads what a browser read on GitHub, and when, off the body of
// a request.
func (s *Server) readProgress(r *http.Request) (progress, at string, err error) {
	var body treehubv1.SaveGoalsProgressRequest
	if err := readJSONUpTo(r, &body, 2*maxGoalsProgress+256); err != nil {
		return "", "", badRequest("invalid_body", err)
	}
	if !isJSONObject(body.Progress, maxGoalsProgress) {
		return "", "", badRequest("invalid_body", fmt.Errorf("expected the progress, a JSON object of at most %d bytes", maxGoalsProgress))
	}
	at, err = s.timeParam("checked_at", body.CheckedAt)
	return body.Progress, at, err
}

// saveGoalsProgress handles PUT /api/goals/progress, and returns the goals as
// they are then: with what another browser read later, or without a plan if it
// was deleted meanwhile.
func (s *Server) saveGoalsProgress(r *http.Request) (any, error) {
	u := userFrom(r.Context())
	progress, at, err := s.readProgress(r)
	if err != nil {
		return nil, err
	}
	err = s.Q.SetGoalsProgress(r.Context(), db.SetGoalsProgressParams{Progress: &progress, CheckedAt: &at, Login: u.Login})
	if err != nil {
		return nil, err
	}
	g, err := s.Q.GetGoals(r.Context(), u.Login)
	if errors.Is(err, sql.ErrNoRows) {
		return s.myGoals(r.Context(), u.Login, nil)
	}
	if err != nil {
		return nil, err
	}
	tellRoom(r, g.Doc)
	return s.myGoals(r.Context(), u.Login, &g)
}

// A pull of the issues is saved like one of the queue (see updates.go), by
// these statements in one transaction. The first two only change the issues if
// they still are at the version of the pull: one saves those that were read,
// the other removes those the plan doesn't link to anymore. The last one moves
// the issues to the next version, with until when each Jira is read from this
// pull on, and returns no row if they weren't at that one, or if the plan is
// gone: else the name of its document, to tell its room.
const saveIssuesQuery = `INSERT INTO {issues} ({key}, key, state)
SELECT ?2, j.value ->> '$.key', j.value ->> '$.state' FROM json_each(?1) AS j
WHERE (SELECT issues_version FROM {plans} WHERE {key} = ?2 AND login = ?4) = ?3
ON CONFLICT ({key}, key) DO UPDATE SET state = excluded.state`

const dropIssuesQuery = `DELETE FROM {issues}
WHERE {key} = ?2 AND key NOT IN (SELECT value FROM json_each(?1))
  AND (SELECT issues_version FROM {plans} WHERE {key} = ?2 AND login = ?4) = ?3`

const moveIssuesQuery = `UPDATE {plans} SET issues_version = issues_version + 1, issues_read = ?1
WHERE {key} = ?2 AND login = ?4 AND issues_version = ?3
RETURNING doc`

// saveIssues saves the pull of a request, of the issues of the user's plan
// that key names.
func (s *Server) saveIssues(r *http.Request, q planStatements, key string) (any, error) {
	u := userFrom(r.Context())
	var body treehubv1.SaveGoalIssuesRequest
	if err := readJSONUpTo(r, &body, maxIssuesBody); err != nil {
		return nil, badRequest("invalid_body", err)
	}
	if len(body.Keys) > maxGoalIssues || len(body.Items) > maxGoalIssues {
		return nil, badRequest("invalid_body", fmt.Errorf("at most %d issues", maxGoalIssues))
	}
	if !isJSONObject(body.Read, maxIssuesRead) {
		return nil, badRequest("invalid_body", fmt.Errorf("expected until when each Jira is read, a JSON object of at most %d bytes", maxIssuesRead))
	}
	for _, issue := range body.Keys {
		if !validIssueKey(issue) {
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
	saved, err := json.Marshal(items)
	if err != nil {
		return nil, err
	}
	keys, err := json.Marshal(append([]string{}, body.Keys...))
	if err != nil {
		return nil, err
	}

	version := int64(body.Version)
	results, err := s.Transact(r.Context(), []db.Statement{
		{Query: q.saveIssues, Args: []any{string(saved), key, version, u.Login}},
		{Query: q.dropIssues, Args: []any{string(keys), key, version, u.Login}},
		{Query: q.moveIssues, Args: []any{body.Read, key, version, u.Login}},
	})
	if err != nil {
		return nil, err
	}
	var moved []struct {
		Doc string `json:"doc"`
	}
	if err := json.Unmarshal(results[len(results)-1], &moved); err != nil {
		return nil, err
	}
	if len(moved) == 0 {
		return nil, versionConflict()
	}
	tellRoom(r, moved[0].Doc)
	return &treehubv1.OkResponse{Ok: true}, nil
}

// saveGoalIssues handles POST /api/goals/issues.
func (s *Server) saveGoalIssues(r *http.Request) (any, error) {
	return s.saveIssues(r, goalStatements, userFrom(r.Context()).Login)
}

// deleteGoals is idempotent: removing a missing plan succeeds. The lists of
// the plan, and who it is shared with, go with it.
func (s *Server) deleteGoals(r *http.Request) (any, error) {
	doc, err := s.Q.DeleteGoals(r.Context(), userFrom(r.Context()).Login)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	tellRoom(r, doc)
	return &treehubv1.OkResponse{Ok: true}, nil
}
