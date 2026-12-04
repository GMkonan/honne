package main

import (
	"database/sql"
	"errors"
	"fmt"
)

func applyPersonalListMigration(db *sql.DB) error {
	return applySQLiteMigration(db, []string{
		"ALTER TABLE store_meta RENAME TO store_meta_v7",
		"CREATE TABLE store_meta (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), json_version INTEGER NOT NULL CHECK (json_version BETWEEN 1 AND 13), next_media_id INTEGER NOT NULL CHECK (next_media_id > 0), next_job_id INTEGER NOT NULL CHECK (next_job_id > 0), next_activity_id INTEGER NOT NULL CHECK (next_activity_id > 0))",
		"INSERT INTO store_meta SELECT singleton, 13, next_media_id, next_job_id, next_activity_id FROM store_meta_v7",
		"DROP TABLE store_meta_v7",
		"CREATE TABLE personal_list_meta (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), next_list_id INTEGER NOT NULL CHECK (next_list_id > 0))",
		"INSERT INTO personal_list_meta VALUES (1, 1)",
		"CREATE TABLE personal_lists (id INTEGER PRIMARY KEY CHECK (id > 0), position INTEGER NOT NULL UNIQUE CHECK (position >= 0), name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120), description TEXT NOT NULL CHECK (length(description) <= 2000))",
		"CREATE TABLE personal_list_items (list_id INTEGER NOT NULL REFERENCES personal_lists(id) ON DELETE RESTRICT, media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE RESTRICT, position INTEGER NOT NULL CHECK (position >= 0), PRIMARY KEY (list_id, media_id), UNIQUE (list_id, position))",
		"PRAGMA user_version = 8",
	})
}

func insertSQLitePersonalLists(tx *sql.Tx, snapshot persistedStore) error {
	if _, err := tx.Exec("INSERT INTO personal_list_meta VALUES (1, ?)", max(1, snapshot.NextListID)); err != nil {
		return fmt.Errorf("write SQLite list counter: %w", err)
	}
	for position, list := range snapshot.PersonalLists {
		if _, err := tx.Exec("INSERT INTO personal_lists (id, position, name, description) VALUES (?, ?, ?, ?)", list.ID, position, list.Name, list.Description); err != nil {
			return fmt.Errorf("write SQLite personal list: %w", err)
		}
		for position, mediaID := range list.MediaIDs {
			if _, err := tx.Exec("INSERT INTO personal_list_items (list_id, media_id, position) VALUES (?, ?, ?)", list.ID, mediaID, position); err != nil {
				return fmt.Errorf("write SQLite list membership: %w", err)
			}
		}
	}
	return nil
}

func readSQLitePersonalLists(db *sql.DB) ([]personalList, error) {
	rows, err := db.Query("SELECT id, position, name, description FROM personal_lists ORDER BY position")
	if err != nil {
		return nil, fmt.Errorf("read SQLite personal lists: %w", err)
	}
	lists := []personalList{}
	indices := map[int]int{}
	for rows.Next() {
		list := personalList{MediaIDs: []int{}}
		var position int
		if err := rows.Scan(&list.ID, &position, &list.Name, &list.Description); err != nil {
			_ = rows.Close()
			return nil, err
		}
		if position != len(lists) {
			_ = rows.Close()
			return nil, errors.New("invalid SQLite personal list position")
		}
		indices[list.ID] = len(lists)
		lists = append(lists, list)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, err
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	members, err := db.Query("SELECT list_id, media_id, position FROM personal_list_items ORDER BY list_id, position")
	if err != nil {
		return nil, fmt.Errorf("read SQLite list memberships: %w", err)
	}
	defer members.Close()
	for members.Next() {
		var listID, mediaID, position int
		if err := members.Scan(&listID, &mediaID, &position); err != nil {
			return nil, err
		}
		index, exists := indices[listID]
		if !exists || position != len(lists[index].MediaIDs) {
			return nil, errors.New("invalid SQLite list membership or position")
		}
		lists[index].MediaIDs = append(lists[index].MediaIDs, mediaID)
	}
	return lists, members.Err()
}
