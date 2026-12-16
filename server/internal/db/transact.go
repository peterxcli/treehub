package db

import (
	"context"
	"encoding/json"
)

// Statement is an SQL statement with its parameters (?1, ?2…).
type Statement struct {
	Query string
	Args  []any
}

// Transactor runs statements in one transaction, all of them or none, and
// returns the rows of each as a JSON array of objects.
//
// The transaction must be serializable: a statement that checks a version and
// one that changes it can't have the change of another request in between. All
// transactions of SQLite are, as it writes one at a time, and so are those of
// D1, which has no other isolation level.
type Transactor func(ctx context.Context, statements []Statement) ([]json.RawMessage, error)
