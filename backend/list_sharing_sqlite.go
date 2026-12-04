package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
)

func applyListSharingMigration(db *sql.DB) error {
	return applySQLiteMigration(db, []string{
		"ALTER TABLE store_meta RENAME TO store_meta_v8",
		"CREATE TABLE store_meta (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), json_version INTEGER NOT NULL CHECK (json_version BETWEEN 1 AND 14), next_media_id INTEGER NOT NULL CHECK (next_media_id > 0), next_job_id INTEGER NOT NULL CHECK (next_job_id > 0), next_activity_id INTEGER NOT NULL CHECK (next_activity_id > 0))",
		"INSERT INTO store_meta SELECT singleton,14,next_media_id,next_job_id,next_activity_id FROM store_meta_v8",
		"DROP TABLE store_meta_v8",
		"CREATE TABLE list_sharing_publication (singleton INTEGER PRIMARY KEY CHECK(singleton=1),payload TEXT NOT NULL CHECK(json_valid(payload) AND json_type(payload)='object'))",
		"PRAGMA user_version=9",
	})
}

func insertSQLiteListSharing(tx *sql.Tx, snapshot persistedStore) error {
	if snapshot.ListSharing == nil {
		return nil
	}
	payload, err := json.Marshal(snapshot.ListSharing)
	if err != nil {
		return err
	}
	_, err = tx.Exec("INSERT INTO list_sharing_publication(singleton,payload) VALUES(1,?)", string(payload))
	if err != nil {
		return fmt.Errorf("persist SQLite list publication: %w", err)
	}
	return nil
}

func readSQLiteListSharing(db *sql.DB) (*listSharingState, error) {
	var payload string
	if err := db.QueryRow("SELECT payload FROM list_sharing_publication WHERE singleton=1").Scan(&payload); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	var state listSharingState
	if err := decodeStrictSQLitePayload(payload, &state); err != nil {
		return nil, errors.New("invalid SQLite list-sharing payload")
	}
	return &state, nil
}
