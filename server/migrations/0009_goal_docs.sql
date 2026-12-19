-- The lists of a plan, what to get done in each of its phases, are a document that several editors write at once:
-- the user in their browsers, and those they share the plan with. They aren't in the `plan` JSON anymore.

-- `doc` names the lists of a plan. Each plan a user makes gets a new name, so the lists of a deleted plan never come
-- back into a new one. The plans that are there get one now.
ALTER TABLE goals ADD COLUMN doc TEXT NOT NULL DEFAULT '';
UPDATE goals SET doc = lower(hex(randomblob(16)));
CREATE UNIQUE INDEX goals_doc ON goals (doc);

-- The document is kept as the changes the editors made to it (it is a CRDT, of Yjs: the changes of all editors make
-- the same lists in whatever order they come). `data` is what an editor sent: bytes the server doesn't look into.
-- `seq` counts them, and the rows up to one may be replaced by a single row that holds all of them. The rows go with
-- the plan.
--
-- Only the Durable Object GoalsRoom (worker-shim) reads and writes this table: it is the one place the editors of a
-- document are connected to. The Go code never does.
CREATE TABLE goal_updates (
  doc TEXT NOT NULL REFERENCES goals(doc) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (doc, seq)
) WITHOUT ROWID;

-- Who a plan is shared with. `guest` is a login on GitHub, in lower case: they may read the plan with how far its
-- user is and its issues, and write its lists. They need no TreeHub account yet. The rows go with the plan.
CREATE TABLE goal_shares (
  login TEXT NOT NULL REFERENCES goals(login) ON UPDATE CASCADE ON DELETE CASCADE,
  guest TEXT NOT NULL,
  PRIMARY KEY (login, guest)
) WITHOUT ROWID;
-- The plans shared with a user
CREATE INDEX goal_shares_guest ON goal_shares (guest);
