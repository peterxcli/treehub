-- The user's goals: a plan for a stretch of time, in phases, with how many pull requests to get merged and to review
-- in each, and what to get done by then; and how far they are, going by GitHub. One plan per user. The server has no
-- GitHub token: the user's browsers read the progress on GitHub, and save it here for all of them.

-- `plan` and `progress` are JSON written and read by the extension (Plan and Progress in app/src/lib/goals.ts).
-- `version` counts the changes the user made to the plan, which are refused when made from another version. What was
-- read on GitHub doesn't count: `checked_at` says when (RFC 3339 UTC with milliseconds, NULL before the first read),
-- and never goes back.
CREATE TABLE goals (
  login TEXT PRIMARY KEY REFERENCES users(login) ON UPDATE CASCADE ON DELETE CASCADE,
  plan TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  progress TEXT,
  checked_at TEXT
);
