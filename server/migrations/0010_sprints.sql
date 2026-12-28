-- The issues of a plan come from several Jiras now: Apache's, and sites of Jira Cloud. One of Apache's is under its
-- key ("HDDS-1234"), as before; one of Jira Cloud under its site and its key ("example.atlassian.net/TEAM-12").

-- Each Jira is read on its own, so one time doesn't say how far they are read anymore. `issues_read` says it for
-- each: a JSON object written and read by the extension, from the site of a Jira ("" for Apache's) to until when the
-- issues have what changed there (RFC 3339). A pull saves it whole, with the issues it read (see
-- internal/api/goals.go). The plans that are there were read in Apache's only.
ALTER TABLE goals ADD COLUMN issues_read TEXT NOT NULL DEFAULT '{}';
UPDATE goals SET issues_read = json_object('', issues_checked_at) WHERE issues_checked_at IS NOT NULL;
ALTER TABLE goals DROP COLUMN issues_checked_at;

-- The sprint plans: another kind of plan, of which a user has many (the API says how many at most). One is a title,
-- and a document that several editors write at once, like the lists of the goals (see 0009_goal_docs.sql): the user
-- in their browsers, and those they share the plan with. What the plan is about is all in that document.

-- `doc` names the plan and its document: lower(hex(randomblob(16))), a new name for each plan. `created_at` is
-- RFC 3339 UTC with milliseconds. `progress` is what the user's browsers read on GitHub of what the document links
-- to there: JSON written and read by the extension. `checked_at` says when (as created_at, NULL before the first
-- read), and never goes back. The issues that the document links to follow Jira like those of the goals (see
-- 0008_goal_issues.sql): `issues_version` counts their pulls, `issues_read` is as the one of the goals above.
CREATE TABLE sprint_plans (
  doc TEXT PRIMARY KEY,
  login TEXT NOT NULL REFERENCES users(login) ON UPDATE CASCADE ON DELETE CASCADE,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL,
  progress TEXT,
  checked_at TEXT,
  issues_version INTEGER NOT NULL DEFAULT 0,
  issues_read TEXT NOT NULL DEFAULT '{}'
);
-- The plans of a user
CREATE INDEX sprint_plans_login ON sprint_plans (login);

-- One row per issue, named as above. `state` is JSON written and read by the extension. The issues go with the plan.
CREATE TABLE sprint_issues (
  doc TEXT NOT NULL REFERENCES sprint_plans(doc) ON DELETE CASCADE,
  key TEXT NOT NULL,
  state TEXT NOT NULL,
  PRIMARY KEY (doc, key)
);

-- The document, kept as the changes the editors made to it, like goal_updates (see 0009_goal_docs.sql). The rows go
-- with the plan.
--
-- Only the Durable Object GoalsRoom (worker-shim) reads and writes this table. The Go code never does.
CREATE TABLE sprint_updates (
  doc TEXT NOT NULL REFERENCES sprint_plans(doc) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (doc, seq)
) WITHOUT ROWID;

-- Who a plan is shared with. `guest` is a login on GitHub, in lower case: they may read the plan with what was read
-- on GitHub and in Jira, and write its document. They need no TreeHub account yet. The rows go with the plan.
CREATE TABLE sprint_shares (
  doc TEXT NOT NULL REFERENCES sprint_plans(doc) ON DELETE CASCADE,
  guest TEXT NOT NULL,
  PRIMARY KEY (doc, guest)
) WITHOUT ROWID;
-- The plans shared with a user
CREATE INDEX sprint_shares_guest ON sprint_shares (guest);
