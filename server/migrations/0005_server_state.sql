-- What the dashboard shows of GitHub. The server has no GitHub token: the user's browsers read GitHub, and share what
-- they read through these tables.

-- The review queue follows GitHub like a replica follows a log. Each pull of a browser reads what changed since
-- queue_checked_at, then saves the new states and how far it read in one transaction, if queue_version still is the
-- one it started from: else another browser pulled meanwhile, and nothing is saved (see internal/api/updates.go).
ALTER TABLE users ADD COLUMN queue_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN queue_checked_at TEXT; -- RFC 3339 UTC with milliseconds, NULL before the first pull

-- JSON written and read by the extension: PRState in app/src/lib/status.ts and RepoDetails in app/src/lib/storage.ts.
ALTER TABLE queue_items ADD COLUMN state TEXT;
ALTER TABLE bookmarks ADD COLUMN details TEXT;

-- Counts the changes the user made to the row (note, review finished, visits), which are refused when made from
-- another version. What was read on GitHub doesn't count.
ALTER TABLE queue_items ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE bookmarks ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

-- As in 0003_notes.sql, but only when what is indexed changes: every pull sets the titles of what it read.
DROP TRIGGER queue_items_search_update;
CREATE TRIGGER queue_items_search_update AFTER UPDATE OF login, repo, title_terms, note_terms ON queue_items
WHEN old.login <> new.login COLLATE BINARY OR old.repo <> new.repo COLLATE BINARY
  OR old.title_terms IS NOT new.title_terms OR old.note_terms IS NOT new.note_terms
BEGIN
  UPDATE search_keys SET login = new.login, repo = new.repo
    WHERE kind = 'queue' AND login = old.login AND repo = old.repo AND number = old.number;
  DELETE FROM search_index
    WHERE rowid = (SELECT id FROM search_keys
                   WHERE kind = 'queue' AND login = new.login AND repo = new.repo AND number = new.number);
  INSERT INTO search_index (rowid, repo, title, note)
    SELECT id, new.repo, new.title_terms, new.note_terms
    FROM search_keys WHERE kind = 'queue' AND login = new.login AND repo = new.repo AND number = new.number;
END;
