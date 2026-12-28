-- Queries compiled by sqlc (see sqlc.yaml). Engine: SQLite (Cloudflare D1).
-- Timestamps are RFC 3339 UTC strings, the same format as the column defaults.

-- ---------- users ----------

-- name: GetUserByGithubID :one
SELECT * FROM users WHERE github_id = ?;

-- name: GetUserByLogin :one
SELECT * FROM users WHERE login = ?;

-- New accounts start at a random token version (see auth.NewTokenVersion).
-- name: InsertUser :exec
INSERT INTO users (login, github_id, token_version) VALUES (?, ?, ?);

-- Moves the account (and, through ON UPDATE CASCADE, its bookmarks, queue and
-- history) to another handle.
-- name: RenameUser :exec
UPDATE users SET login = ? WHERE github_id = ?;

-- name: TouchUserLogin :one
UPDATE users
SET name = ?,
    avatar_url = ?,
    last_login_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
WHERE github_id = ?
RETURNING *;

-- Revokes every session issued so far (they carry the old version).
-- name: BumpTokenVersion :exec
UPDATE users SET token_version = token_version + 1 WHERE github_id = ?;

-- Deletes the account; ON DELETE CASCADE removes its bookmarks, queue and history.
-- name: DeleteUser :exec
DELETE FROM users WHERE github_id = ?;

-- name: SetHistorySettings :one
UPDATE users SET history_retention_days = ?, history_paused = ? WHERE github_id = ?
RETURNING *;

-- ---------- bookmarks ----------

-- rowid breaks ties between rows created in the same second.
-- name: ListBookmarks :many
SELECT * FROM bookmarks WHERE login = ? ORDER BY created_at DESC, rowid DESC;

-- name: GetBookmark :one
SELECT * FROM bookmarks WHERE login = ? AND repo = ?;

-- name: CountBookmarks :one
SELECT COUNT(*) FROM bookmarks WHERE login = ?;

-- No row when it is bookmarked already. note_terms is the note as the search indexes it (see
-- migrations/0003_notes.sql).
-- name: InsertBookmark :one
INSERT INTO bookmarks (login, repo, note, note_terms) VALUES (?, ?, ?, ?)
ON CONFLICT (login, repo) DO NOTHING
RETURNING *;

-- Here and below, no row when the row has another version (see migrations/0005_server_state.sql).
-- name: SetBookmarkNote :one
UPDATE bookmarks SET note = ?, note_terms = ?, version = version + 1
WHERE login = ? AND repo = ? AND version = ?
RETURNING *;

-- name: DeleteBookmark :exec
DELETE FROM bookmarks WHERE login = ? AND repo = ?;

-- ---------- review queue ----------

-- name: ListQueueItems :many
SELECT * FROM queue_items WHERE login = ? ORDER BY added_at DESC, rowid DESC;

-- name: GetQueueItem :one
SELECT * FROM queue_items WHERE login = ? AND repo = ? AND number = ?;

-- name: CountQueueItems :one
SELECT COUNT(*) FROM queue_items WHERE login = ?;

-- No row when it is queued already. *_terms are the texts as the search indexes them (see migrations/0003_notes.sql).
-- name: InsertQueueItem :one
INSERT INTO queue_items (login, repo, number, title, title_terms, note, note_terms) VALUES (?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (login, repo, number) DO NOTHING
RETURNING *;

-- name: SetQueueItemNote :one
UPDATE queue_items SET note = ?, note_terms = ?, version = version + 1
WHERE login = ? AND repo = ? AND number = ? AND version = ?
RETURNING *;

-- Whatever the version: the latest visit counts.
-- name: MarkQueueItemSeen :one
UPDATE queue_items
SET last_seen_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), version = version + 1
WHERE login = ? AND repo = ? AND number = ?
RETURNING *;

-- Finishing again replaces both (see migrations/0004_finished.sql).
-- name: FinishQueueItem :one
UPDATE queue_items SET finished_at = ?, finished_head_oid = ?, version = version + 1
WHERE login = ? AND repo = ? AND number = ? AND version = ?
RETURNING *;

-- name: UnfinishQueueItem :one
UPDATE queue_items SET finished_at = NULL, finished_head_oid = NULL, version = version + 1
WHERE login = ? AND repo = ? AND number = ? AND version = ?
RETURNING *;

-- name: DeleteQueueItem :exec
DELETE FROM queue_items WHERE login = ? AND repo = ? AND number = ?;

-- ---------- history ----------
-- The Worker passes the timestamps (RFC 3339 UTC with milliseconds) instead of
-- using SQLite's clock: milliseconds keep quick views in order, and the
-- retention cutoffs come from the same clock, which tests can move.

-- A view without a title: a new row starts with both times at viewed_at and
-- view_count 1; a known one counts the view, moves last_viewed_at, keeps its
-- title and takes the request's spelling of the repo.
-- name: RecordView :one
INSERT INTO history (login, kind, repo, number, first_viewed_at, last_viewed_at)
VALUES (@login, @kind, @repo, @number, @viewed_at, @viewed_at)
ON CONFLICT (login, kind, repo, number) DO UPDATE SET
  repo = excluded.repo,
  last_viewed_at = excluded.last_viewed_at,
  view_count = history.view_count + 1
RETURNING *;

-- The same with a title from the request, which replaces the stored one.
-- name: RecordViewWithTitle :one
INSERT INTO history (login, kind, repo, number, title, first_viewed_at, last_viewed_at)
VALUES (@login, @kind, @repo, @number, @title, @viewed_at, @viewed_at)
ON CONFLICT (login, kind, repo, number) DO UPDATE SET
  repo = excluded.repo,
  title = excluded.title,
  last_viewed_at = excluded.last_viewed_at,
  view_count = history.view_count + 1
RETURNING *;

-- The first page, last viewed first. Rows last viewed before since (the
-- retention) are left out even if they are not pruned yet. An empty kind lists
-- both kinds; written this way SQLite still reads history_recent in order,
-- while a plain "kind = ?" makes it sort part of the result in a temporary B-tree.
-- name: ListHistory :many
SELECT * FROM history
WHERE login = @login AND last_viewed_at >= @since AND (kind = @kind OR @kind = '')
ORDER BY last_viewed_at DESC, kind DESC, repo DESC, number DESC
LIMIT @page_size;

-- The page after a cursor (the last row of the previous page). The row value
-- comparison lets SQLite seek history_recent straight to the cursor. sqlc types
-- all its parameters like the first column (text); SQLite still compares
-- after_number as an integer (the column's affinity).
-- name: ListHistoryAfter :many
SELECT * FROM history
WHERE login = @login AND last_viewed_at >= @since AND (kind = @kind OR @kind = '')
  AND (last_viewed_at, kind, repo, number) < (@after_viewed_at, @after_kind, @after_repo, @after_number)
ORDER BY last_viewed_at DESC, kind DESC, repo DESC, number DESC
LIMIT @page_size;

-- Deletes the rows last viewed before the retention.
-- name: PruneHistory :exec
DELETE FROM history WHERE login = @login AND last_viewed_at < @before;

-- Keeps the user's max_rows most recently viewed rows and deletes the others.
-- name: TrimHistory :exec
DELETE FROM history WHERE rowid IN (
  SELECT h.rowid FROM history AS h WHERE h.login = @login
  ORDER BY h.last_viewed_at DESC, h.kind DESC, h.repo DESC, h.number DESC
  LIMIT -1 OFFSET @max_rows
);

-- name: DeleteHistoryItem :exec
DELETE FROM history WHERE login = ? AND kind = ? AND repo = ? AND number = ?;

-- name: ClearHistory :exec
DELETE FROM history WHERE login = ?;

-- ---------- activity ----------
-- Saved, pruned and cleared by internal/api/activity.go, in one transaction.

-- The first page, the latest first.
-- name: ListActivity :many
SELECT id, at, details FROM activity
WHERE login = @login
ORDER BY at DESC, id DESC
LIMIT @page_size;

-- The page after a cursor (the last row of the previous page), as ListHistoryAfter.
-- name: ListActivityAfter :many
SELECT id, at, details FROM activity
WHERE login = @login AND (at, id) < (@after_at, @after_id)
ORDER BY at DESC, id DESC
LIMIT @page_size;

-- ---------- goals ----------
-- See migrations/0007_goals.sql.

-- name: GetGoals :one
SELECT * FROM goals WHERE login = ?;

-- The plan of a user, if they share it with a guest: see migrations/0009_goal_docs.sql. GitHub takes logins the
-- same in any case.
-- name: GetSharedGoals :one
SELECT * FROM goals
WHERE lower(goals.login) = lower(@of)
  AND EXISTS (SELECT 1 FROM goal_shares WHERE goal_shares.login = goals.login AND goal_shares.guest = @guest);

-- The first plan, with a new name for its lists. No row when the user has one already.
-- name: InsertGoals :one
INSERT INTO goals (login, plan, doc) VALUES (?, ?, lower(hex(randomblob(16))))
ON CONFLICT (login) DO NOTHING
RETURNING *;

-- No row when the plan has another version, or is gone.
-- name: SetGoalsPlan :one
UPDATE goals SET plan = ?, version = version + 1
WHERE login = ? AND version = ?
RETURNING *;

-- What a browser read on GitHub. An older read than the one saved changes nothing.
-- name: SetGoalsProgress :exec
UPDATE goals SET progress = @progress, checked_at = @checked_at
WHERE login = @login AND (checked_at IS NULL OR checked_at < @checked_at);

-- The name of the lists that went with the plan. No row without a plan.
-- name: DeleteGoals :one
DELETE FROM goals WHERE login = ? RETURNING doc;

-- The issues of the plan, see migrations/0008_goal_issues.sql. A pull saves them in internal/api/goals.go.
-- name: ListGoalIssues :many
SELECT key, state FROM goal_issues WHERE login = ? ORDER BY key;

-- Who a user shares their plan with (the rows of their login), and whose plans are shared with them (the rows they
-- are the guest of: `guest` is their login in lower case). Each in the order of the names.
-- name: ListGoalSharing :many
SELECT login, guest FROM goal_shares
WHERE login = @login OR guest = @guest
ORDER BY guest, login COLLATE NOCASE;

-- ---------- sprint plans ----------
-- See migrations/0010_sprints.sql.

-- The plans of a user, and those shared with them (`guest` is their login in lower case), newest first. rowid
-- breaks ties between plans made in the same millisecond.
-- name: ListSprintPlans :many
SELECT doc, login, title, created_at FROM sprint_plans
WHERE login = @login OR doc IN (SELECT doc FROM sprint_shares WHERE guest = @guest)
ORDER BY created_at DESC, rowid DESC;

-- A plan, for its user or one it is shared with. No row for anybody else.
-- name: GetSprintPlan :one
SELECT * FROM sprint_plans
WHERE sprint_plans.doc = @doc
  AND (login = @login
    OR EXISTS (SELECT 1 FROM sprint_shares WHERE sprint_shares.doc = sprint_plans.doc AND guest = @guest));

-- A new plan, with a new name. No row when the user has max_plans already.
-- name: InsertSprintPlan :one
INSERT INTO sprint_plans (doc, login, title, created_at)
SELECT lower(hex(randomblob(16))), @login, @title, @created_at
WHERE (SELECT COUNT(*) FROM sprint_plans AS theirs WHERE theirs.login = @login) < CAST(@max_plans AS INTEGER)
RETURNING *;

-- Here and below, only the user of a plan changes it: no row, or no change, when it is another's, or gone.
-- name: SetSprintPlanTitle :one
UPDATE sprint_plans SET title = ? WHERE doc = ? AND login = ?
RETURNING *;

-- What a browser read on GitHub. An older read than the one saved changes nothing.
-- name: SetSprintPlanProgress :exec
UPDATE sprint_plans SET progress = @progress, checked_at = @checked_at
WHERE doc = @doc AND login = @login AND (checked_at IS NULL OR checked_at < @checked_at);

-- The document, its issues and who the plan is shared with go with it.
-- name: DeleteSprintPlan :one
DELETE FROM sprint_plans WHERE doc = ? AND login = ? RETURNING doc;

-- The issues of a plan. A pull saves them in internal/api/goals.go, as those of the goals.
-- name: ListSprintIssues :many
SELECT key, state FROM sprint_issues WHERE doc = ? ORDER BY key;

-- Who a plan is shared with, in the order of the names.
-- name: ListSprintShares :many
SELECT guest FROM sprint_shares WHERE doc = ? ORDER BY guest;
