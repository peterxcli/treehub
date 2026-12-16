//go:build js && wasm

package main

import (
	"context"
	"encoding/json"
	"errors"
	"syscall/js"

	"github.com/peterxcli/treehub/server/internal/db"
)

// transactD1 runs the statements with D1's batch(), which is one transaction:
// https://developers.cloudflare.com/d1/worker-api/d1-database/#batch
// (The database/sql driver of D1 has no transactions.)
func transactD1(database js.Value) db.Transactor {
	return func(_ context.Context, statements []db.Statement) ([]json.RawMessage, error) {
		batch := js.Global().Get("Array").New()
		for _, statement := range statements {
			batch.Call("push", database.Call("prepare", statement.Query).Call("bind", statement.Args...))
		}
		results, err := await(database.Call("batch", batch))
		if err != nil {
			return nil, err
		}
		rows := make([]json.RawMessage, len(statements))
		for i := range rows {
			text := js.Global().Get("JSON").Call("stringify", results.Index(i).Get("results")).String()
			rows[i] = json.RawMessage(text)
		}
		return rows, nil
	}
}

func await(promise js.Value) (js.Value, error) {
	type outcome struct {
		value js.Value
		err   error
	}
	done := make(chan outcome, 1)
	resolved := js.FuncOf(func(_ js.Value, args []js.Value) any {
		done <- outcome{value: args[0]}
		return nil
	})
	defer resolved.Release()
	rejected := js.FuncOf(func(_ js.Value, args []js.Value) any {
		done <- outcome{err: errors.New("d1: " + args[0].Call("toString").String())}
		return nil
	})
	defer rejected.Release()
	promise.Call("then", resolved, rejected)
	result := <-done
	return result.value, result.err
}
