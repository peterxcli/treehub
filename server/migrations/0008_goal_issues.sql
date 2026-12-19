-- The issues in Apache's Jira that the user's plan links to, as the dashboard shows them: their title and status.
-- The server doesn't read Jira: the user's browsers do, those allowed to, and share what they read through this table.

-- The issues follow Jira like the review queue follows GitHub (see 0005_server_state.sql). Each pull of a browser
-- reads the issues that the table lacks, and of the others those that changed since issues_checked_at, then saves
-- them and how far it read in one transaction, if issues_version still is the one it started from: else another
-- browser pulled meanwhile, and nothing is saved (see internal/api/goals.go).
ALTER TABLE goals ADD COLUMN issues_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE goals ADD COLUMN issues_checked_at TEXT; -- RFC 3339 UTC with milliseconds, NULL before the first pull

-- One row per issue, under its key in Jira ("HDDS-1234"). `state` is JSON written and read by the extension
-- (JiraIssue in app/src/lib/goals.ts). The issues go with the plan.
CREATE TABLE goal_issues (
  login TEXT NOT NULL REFERENCES goals(login) ON UPDATE CASCADE ON DELETE CASCADE,
  key TEXT NOT NULL,
  state TEXT NOT NULL,
  PRIMARY KEY (login, key)
);
