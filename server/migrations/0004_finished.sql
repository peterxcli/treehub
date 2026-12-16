-- Queued pull requests the user finished reviewing, whether or not they are merged. They stay in the queue, apart
-- from those to review, until the user puts them back or something new on GitHub does (the extension decides).

-- As of when the user finished their review (RFC 3339 UTC with milliseconds), NULL while it is to review: the user
-- knew what was on the pull request then, so what came later is new to them.
ALTER TABLE queue_items ADD COLUMN finished_at TEXT;
-- The head commit the pull request had then, if known. The date of a commit doesn't tell when it was pushed.
ALTER TABLE queue_items ADD COLUMN finished_head_oid TEXT;
