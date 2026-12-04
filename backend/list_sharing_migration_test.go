package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func schemaEightSharingFixture(t *testing.T, conflict bool) (string, []byte) {
	t.Helper()
	s, _, _ := sharingFixture(t)
	snapshot := s.cloneSnapshotLocked()
	snapshot.Version = 13
	path := filepath.Join(t.TempDir(), "schema-eight.db")
	db, err := openSQLiteDatabase(path, "rwc")
	if err != nil {
		t.Fatal(err)
	}
	oldSchema := strings.Split(sqliteSchema, "CREATE TABLE list_sharing_publication")[0] + "PRAGMA user_version = 8;"
	oldSchema = strings.ReplaceAll(oldSchema, "BETWEEN 1 AND 14", "BETWEEN 1 AND 13")
	if _, err = db.Exec(oldSchema); err != nil {
		t.Fatal(err)
	}
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	if err = insertSQLiteSnapshot(tx, snapshot); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	if conflict {
		if _, err = db.Exec("CREATE TABLE list_sharing_publication(preserved TEXT); INSERT INTO list_sharing_publication VALUES('keep')"); err != nil {
			t.Fatal(err)
		}
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return path, data
}

func TestListSharingSchemaEightUpgradeDisabledAndRollbackCopy(t *testing.T) {
	path, before := schemaEightSharingFixture(t, false)
	s, err := newSQLiteStore(path)
	if err != nil {
		t.Fatal(err)
	}
	if s.listSharing != nil || len(s.items) != 3 || len(s.personalLists) != 1 || !reflect.DeepEqual(s.personalLists[0].MediaIDs, []int{2, 1}) {
		t.Fatal("migration changed data or activated publication")
	}
	var schema, version int
	if err = s.db.QueryRow("PRAGMA user_version").Scan(&schema); err != nil || schema != 9 {
		t.Fatal("wrong SQLite version")
	}
	if err = s.db.QueryRow("SELECT json_version FROM store_meta").Scan(&version); err != nil || version != 14 {
		t.Fatal("wrong JSON version")
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := newSQLiteStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if reopened.listSharing != nil {
		t.Fatal("restart armed sharing")
	}
	rollback := filepath.Join(t.TempDir(), "rollback.db")
	if err = os.WriteFile(rollback, before, 0600); err != nil {
		t.Fatal(err)
	}
	db, err := openSQLiteDatabase(rollback, "ro")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err = db.QueryRow("PRAGMA user_version").Scan(&schema); err != nil || schema != 8 {
		t.Fatal("original rollback copy was modified")
	}
}

func TestListSharingMigrationFailureRollsBackAllDDL(t *testing.T) {
	path, _ := schemaEightSharingFixture(t, true)
	if err := migrateSQLiteSchema(path); err == nil {
		t.Fatal("conflicting table migration succeeded")
	}
	db, err := openSQLiteDatabase(path, "ro")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var schema, version, temporary int
	var kept string
	if err = db.QueryRow("PRAGMA user_version").Scan(&schema); err != nil {
		t.Fatal(err)
	}
	if err = db.QueryRow("SELECT json_version FROM store_meta").Scan(&version); err != nil {
		t.Fatal(err)
	}
	if err = db.QueryRow("SELECT count(*) FROM sqlite_master WHERE name='store_meta_v8'").Scan(&temporary); err != nil {
		t.Fatal(err)
	}
	if err = db.QueryRow("SELECT preserved FROM list_sharing_publication").Scan(&kept); err != nil {
		t.Fatal(err)
	}
	if schema != 8 || version != 13 || temporary != 0 || kept != "keep" {
		t.Fatal("failed migration left partial state")
	}
}

func TestListSharingRestoreNeverAdoptsDonorAuthority(t *testing.T) {
	donor, p, _ := sharingFixture(t)
	activateList(t, p, listSharePolicy{}, false)
	full, _ := json.Marshal(donor.cloneSnapshotLocked())
	destination := validationSQLiteStore(t)
	request := httptest.NewRequest("POST", "/api/backup/restore", bytes.NewReader(full))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set(restoreConfirmationHeader, "replace")
	response := httptest.NewRecorder()
	(&app{store: destination}).restoreBackup(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("restore failed: %s", response.Body.String())
	}
	c := destination.listSharing
	if c == nil || c.Armed || c.PublisherToken != "" || c.RecoveryToken != "" || c.InviteCode != "" || c.Shares[0].ReadToken != "" || c.Shares[0].Active {
		t.Fatal("restore adopted donor publication authority")
	}
	backup, err := destination.backupSnapshot()
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(backup, []byte(donor.listSharing.PublisherToken)) {
		t.Fatal("donor credential retained")
	}
}
