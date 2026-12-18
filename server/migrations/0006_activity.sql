-- What the user did on GitHub, day by day: their pushes, pull requests, reviews and comments, and the reviews asked
-- of them. The server has no GitHub token: the user's browsers read it on GitHub, and save it here for all of them.

-- One row per thing that happened, under an id made from GitHub's own, so that saving it again changes nothing.
-- `at` is RFC 3339 UTC with milliseconds, written by the Worker: it sorts chronologically as text. `details` is JSON
-- written and read by the extension (ActivityEntry in app/src/lib/activity.ts).
CREATE TABLE activity (
  login TEXT NOT NULL REFERENCES users(login) ON UPDATE CASCADE ON DELETE CASCADE,
  id TEXT NOT NULL,
  at TEXT NOT NULL,
  details TEXT NOT NULL,
  PRIMARY KEY (login, id)
);
-- The listing and its cursor: the latest first
CREATE INDEX activity_recent ON activity (login, at DESC, id DESC);

-- Until when GitHub's activity is saved (NULL before the first time); from when: nothing that happened before the
-- user last cleared or resumed it is saved (NULL: no limit); and whether the user paused it: nothing is saved meanwhile.
ALTER TABLE users ADD COLUMN activity_checked_at TEXT;
ALTER TABLE users ADD COLUMN activity_from TEXT;
ALTER TABLE users ADD COLUMN activity_paused INTEGER NOT NULL DEFAULT 0;
