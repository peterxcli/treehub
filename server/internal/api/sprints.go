package api

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"unicode/utf8"

	treehubv1 "github.com/peterxcli/treehub/server/gen/go/treehub/v1"
	"github.com/peterxcli/treehub/server/internal/db"
)

// A sprint plan is another kind of plan than the goals (goals.go), and a user
// has many: a title, and a document that the editors of the plan write
// together, like the lists of the goals. What the plan is about is all in that
// document. The extension reads on GitHub and in Jira what the document links
// to, and saves it here, as it does for the goals: the server keeps it as JSON,
// without looking into it.
//
// The plan is named by its document, whose room is told when something of the
// plan changed (tellRoom). Those the plan is shared with read all of it, and
// write the document. Only its user changes the rest: for anybody else, there
// is no such plan then.

const (
	maxSprintPlans = 50
	maxSprintTitle = 100 // characters
)

var sprintStatements = statementsOf("sprint_plans", "sprint_issues", "sprint_shares", "doc")

// sprintParam returns the name of the plan from the path.
func sprintParam(r *http.Request) (string, error) {
	doc := param(r, "id")
	if !validDoc(doc) {
		return "", errNoPlan
	}
	return doc, nil
}

// sprintOf finds the plan a request is about: the user's own, or one that is
// shared with them. Without such a plan, the error is errNoPlan: no plan, or
// one that isn't shared, which a request can't tell apart.
func (s *Server) sprintOf(r *http.Request) (p db.SprintPlan, own bool, err error) {
	u := userFrom(r.Context())
	doc, err := sprintParam(r)
	if err != nil {
		return p, false, err
	}
	p, err = s.Q.GetSprintPlan(r.Context(), db.GetSprintPlanParams{Doc: doc, Login: u.Login, Guest: strings.ToLower(u.Login)})
	if errors.Is(err, sql.ErrNoRows) {
		err = errNoPlan
	}
	return p, p.Login == u.Login, err
}

// ownSprint finds it if it is the user's own.
func (s *Server) ownSprint(r *http.Request) (db.SprintPlan, error) {
	p, own, err := s.sprintOf(r)
	if err == nil && !own {
		err = errNoPlan
	}
	return p, err
}

// sprintTitle reads the title of a plan off the body of a request.
func sprintTitle(r *http.Request) (string, error) {
	var body treehubv1.PutSprintPlanRequest
	if err := readJSON(r, &body); err != nil {
		return "", badRequest("invalid_body", err)
	}
	title := strings.TrimSpace(body.Title)
	if n := utf8.RuneCountInString(title); n < 1 || n > maxSprintTitle {
		return "", badRequest("invalid_body", fmt.Errorf("expected a title of 1 to %d characters", maxSprintTitle))
	}
	return title, nil
}

// sprintPlan answers a plan with its issues, and for its user with who it is
// shared with.
func (s *Server) sprintPlan(ctx context.Context, p db.SprintPlan, own bool) (*treehubv1.SprintPlan, error) {
	rows, err := s.Q.ListSprintIssues(ctx, p.Doc)
	if err != nil {
		return nil, err
	}
	issues := make([]*treehubv1.GoalIssue, 0, len(rows))
	for _, row := range rows {
		issues = append(issues, &treehubv1.GoalIssue{Key: row.Key, State: row.State})
	}
	plan := &treehubv1.SprintPlan{
		Id: p.Doc, Title: p.Title, Owner: p.Login, CreatedAt: p.CreatedAt, Progress: p.Progress, CheckedAt: p.CheckedAt,
		Issues: issues, IssuesVersion: int32(p.IssuesVersion), IssuesRead: p.IssuesRead,
	}
	if own {
		if plan.SharedWith, err = s.Q.ListSprintShares(ctx, p.Doc); err != nil {
			return nil, err
		}
	}
	return plan, nil
}

// listSprints handles GET /api/sprints: the plans of the user and those shared
// with them, without what is read whole with each (getSprint).
func (s *Server) listSprints(r *http.Request) (any, error) {
	u := userFrom(r.Context())
	rows, err := s.Q.ListSprintPlans(r.Context(), db.ListSprintPlansParams{Login: u.Login, Guest: strings.ToLower(u.Login)})
	if err != nil {
		return nil, err
	}
	res := &treehubv1.SprintPlans{Plans: make([]*treehubv1.SprintPlan, 0, len(rows))}
	for _, row := range rows {
		res.Plans = append(res.Plans, &treehubv1.SprintPlan{Id: row.Doc, Title: row.Title, Owner: row.Login, CreatedAt: row.CreatedAt})
	}
	return res, nil
}

// postSprint handles POST /api/sprints: a new plan, with a new name for its
// document.
func (s *Server) postSprint(r *http.Request) (any, error) {
	u := userFrom(r.Context())
	title, err := sprintTitle(r)
	if err != nil {
		return nil, err
	}
	p, err := s.Q.InsertSprintPlan(r.Context(), db.InsertSprintPlanParams{
		Login: u.Login, Title: title, CreatedAt: historyTime(s.now()), MaxPlans: maxSprintPlans,
	})
	if errors.Is(err, sql.ErrNoRows) {
		return nil, badRequest("limit_reached", fmt.Errorf("at most %d sprint plans per user", maxSprintPlans))
	}
	if err != nil {
		return nil, err
	}
	return s.sprintPlan(r.Context(), p, true)
}

// getSprint handles GET /api/sprints/{id}.
func (s *Server) getSprint(r *http.Request) (any, error) {
	p, own, err := s.sprintOf(r)
	if err != nil {
		return nil, err
	}
	return s.sprintPlan(r.Context(), p, own)
}

// liveSprint handles GET /api/sprints/{id}/live: which document the user may
// write, and as who. The Worker asks as it does for the goals (liveGoals).
func (s *Server) liveSprint(r *http.Request) (any, error) {
	p, own, err := s.sprintOf(r)
	if err != nil {
		return nil, err
	}
	return &treehubv1.GoalsLive{Doc: p.Doc, Login: userFrom(r.Context()).Login, Owner: own}, nil
}

// putSprint handles PUT /api/sprints/{id}: another title.
func (s *Server) putSprint(r *http.Request) (any, error) {
	doc, err := sprintParam(r)
	if err != nil {
		return nil, err
	}
	title, err := sprintTitle(r)
	if err != nil {
		return nil, err
	}
	p, err := s.Q.SetSprintPlanTitle(r.Context(), db.SetSprintPlanTitleParams{Title: title, Doc: doc, Login: userFrom(r.Context()).Login})
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errNoPlan
	}
	if err != nil {
		return nil, err
	}
	tellRoom(r, p.Doc)
	return s.sprintPlan(r.Context(), p, true)
}

// putSprintShares handles PUT /api/sprints/{id}/shares: who the user shares
// the plan with, from now on.
func (s *Server) putSprintShares(r *http.Request) (any, error) {
	doc, err := sprintParam(r)
	if err != nil {
		return nil, err
	}
	if err := s.saveShares(r, sprintStatements, doc); err != nil {
		return nil, err
	}
	p, err := s.ownSprint(r)
	if err != nil {
		return nil, err
	}
	tellRoom(r, p.Doc)
	return s.sprintPlan(r.Context(), p, true)
}

// saveSprintProgress handles PUT /api/sprints/{id}/progress, and returns the
// plan as it is then: with what another browser read later.
func (s *Server) saveSprintProgress(r *http.Request) (any, error) {
	doc, err := sprintParam(r)
	if err != nil {
		return nil, err
	}
	progress, at, err := s.readProgress(r)
	if err != nil {
		return nil, err
	}
	err = s.Q.SetSprintPlanProgress(r.Context(), db.SetSprintPlanProgressParams{
		Progress: &progress, CheckedAt: &at, Doc: doc, Login: userFrom(r.Context()).Login,
	})
	if err != nil {
		return nil, err
	}
	p, err := s.ownSprint(r)
	if err != nil {
		return nil, err
	}
	tellRoom(r, p.Doc)
	return s.sprintPlan(r.Context(), p, true)
}

// saveSprintIssues handles POST /api/sprints/{id}/issues.
func (s *Server) saveSprintIssues(r *http.Request) (any, error) {
	doc, err := sprintParam(r)
	if err != nil {
		return nil, err
	}
	return s.saveIssues(r, sprintStatements, doc)
}

// deleteSprint is idempotent: removing a missing plan succeeds. Its document,
// its issues and who it is shared with go with it.
func (s *Server) deleteSprint(r *http.Request) (any, error) {
	doc, err := sprintParam(r)
	if err != nil {
		return nil, err
	}
	doc, err = s.Q.DeleteSprintPlan(r.Context(), db.DeleteSprintPlanParams{Doc: doc, Login: userFrom(r.Context()).Login})
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	tellRoom(r, doc)
	return &treehubv1.OkResponse{Ok: true}, nil
}
