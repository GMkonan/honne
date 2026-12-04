package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
)

const personalListSeed = `{"version":11,"items":[{"id":1,"title":"Anime","type":"anime","status":"in_progress","progress":5},{"id":2,"title":"Film","type":"movie","status":"completed","rating":8},{"id":3,"title":"Game","type":"game","status":"planned"}],"favoriteMediaIds":[2,1],"topNineMediaIds":[1]}`

func personalListRequest(t *testing.T, a *app, method, path string, input personalListInput, status int) personalList {
	t.Helper()
	body, err := json.Marshal(input)
	if err != nil {
		t.Fatal(err)
	}
	data := validationSQLiteRequest(t, a, method, path, "application/json", body, status)
	var list personalList
	if status < 300 && status != http.StatusNoContent {
		if err := json.Unmarshal(data, &list); err != nil {
			t.Fatal(err)
		}
	}
	return list
}

func TestPersonalListsMixedMediaPersistAndRestoreWithoutChangingLibrary(t *testing.T) {
	for _, storage := range []string{"json", "sqlite"} {
		t.Run(storage, func(t *testing.T) {
			s := validationSQLiteStore(t)
			if storage == "json" {
				var err error
				s, err = newStore(filepath.Join(t.TempDir(), "media.json"))
				if err != nil {
					t.Fatal(err)
				}
				defer s.Close()
			}
			a := &app{store: s}
			validationSQLiteRequest(t, a, http.MethodPost, "/api/backup/restore", "application/json", []byte(personalListSeed), http.StatusOK)
			before, _ := s.backupSnapshot()
			first := personalListRequest(t, a, http.MethodPost, "/api/lists", personalListInput{Name: "  Watch together  ", Description: " Private ", MediaIDs: []int{3, 1, 2}}, http.StatusCreated)
			if first.ID != 1 || first.Name != "Watch together" || first.Description != "Private" || !reflect.DeepEqual(first.MediaIDs, []int{3, 1, 2}) {
				t.Fatalf("unexpected list: %+v", first)
			}
			second := personalListRequest(t, a, http.MethodPost, "/api/lists", personalListInput{Name: "Another", MediaIDs: []int{1}}, http.StatusCreated)
			var preview backupPreview
			previewData := validationSQLiteRequest(t, a, http.MethodPost, "/api/backup/preview", "application/json", mustPersonalListBackup(t, s), http.StatusOK)
			if err := json.Unmarshal(previewData, &preview); err != nil || preview.PersonalLists != 2 {
				t.Fatalf("backup preview lost lists: %+v, %v", preview, err)
			}
			personalListRequest(t, a, http.MethodPut, "/api/lists/1", personalListInput{Name: "Renamed", MediaIDs: []int{2, 3, 1}}, http.StatusOK)
			after, _ := s.backupSnapshot()
			var original, changed persistedStore
			if err := json.Unmarshal(before, &original); err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(after, &changed); err != nil {
				t.Fatal(err)
			}
			changed.PersonalLists, changed.NextListID = original.PersonalLists, original.NextListID
			if !reflect.DeepEqual(original, changed) {
				t.Fatal("list edits changed unrelated Library state")
			}
			if err := s.Close(); err != nil {
				t.Fatal(err)
			}
			var reopened *store
			var err error
			if storage == "json" {
				reopened, err = newStore(s.path)
			} else {
				reopened, err = newSQLiteStore(s.path)
			}
			if err != nil {
				t.Fatal(err)
			}
			defer reopened.Close()
			got, err := reopened.backupSnapshot()
			if err != nil || !bytes.Equal(got, after) {
				t.Fatalf("restart changed lists: %v", err)
			}
			restored := validationSQLiteStore(t)
			validationSQLiteRequest(t, &app{store: restored}, http.MethodPost, "/api/backup/restore", "application/json", after, http.StatusOK)
			if err := restored.Close(); err != nil {
				t.Fatal(err)
			}
			verified, err := newSQLiteStore(restored.path)
			if err != nil {
				t.Fatal(err)
			}
			defer verified.Close()
			got, err = verified.backupSnapshot()
			if err != nil || !bytes.Equal(got, after) {
				t.Fatalf("restore changed lists: %v", err)
			}
			validationSQLiteRequest(t, &app{store: reopened}, http.MethodDelete, fmt.Sprintf("/api/lists/%d", second.ID), "", nil, http.StatusNoContent)
			third := personalListRequest(t, &app{store: reopened}, http.MethodPost, "/api/lists", personalListInput{Name: "New"}, http.StatusCreated)
			if third.ID <= second.ID || len(reopened.items) != 3 {
				t.Fatal("list deletion reused an ID or deleted Library titles")
			}
			validationSQLiteRequest(t, &app{store: verified}, http.MethodPost, "/api/backup/restore", "application/json", []byte(personalListSeed), http.StatusOK)
			if len(verified.listPersonalLists()) != 0 {
				t.Fatal("old backup retained newer lists")
			}
		})
	}
}

func TestPersonalListsRejectInvalidInputAndBackupsAtomically(t *testing.T) {
	s := validationSQLiteStore(t)
	a := &app{store: s}
	validationSQLiteRequest(t, a, http.MethodPost, "/api/backup/restore", "application/json", []byte(personalListSeed), http.StatusOK)
	personalListRequest(t, a, http.MethodPost, "/api/lists", personalListInput{Name: "Valid", MediaIDs: []int{1}}, http.StatusCreated)
	before, _ := s.backupSnapshot()
	for _, input := range []personalListInput{{}, {Name: " "}, {Name: "\x00"}, {Name: "Valid", Description: "\x00"}, {Name: strings.Repeat("a", 121)}, {Name: "Valid", Description: strings.Repeat("a", 2001)}, {Name: "Valid", MediaIDs: []int{1, 1}}, {Name: "Valid", MediaIDs: []int{999}}, {Name: "Valid", MediaIDs: []int{-1}}} {
		personalListRequest(t, a, http.MethodPost, "/api/lists", input, http.StatusUnprocessableEntity)
		personalListRequest(t, a, http.MethodPut, "/api/lists/1", input, http.StatusUnprocessableEntity)
	}
	for _, body := range []string{`{`, `{"name":"x","extra":true}`, `{"name":"x"} {}`, `{"name":1}`, strings.Repeat(" ", 1<<20) + `{}`} {
		validationSQLiteRequest(t, a, http.MethodPost, "/api/lists", "application/json", []byte(body), http.StatusBadRequest)
	}
	for _, path := range []string{"/api/lists/0", "/api/lists/no"} {
		validationSQLiteRequest(t, a, http.MethodGet, path, "", nil, http.StatusBadRequest)
	}
	validationSQLiteRequest(t, a, http.MethodPost, "/api/lists", "text/plain", []byte(`{}`), http.StatusUnsupportedMediaType)
	validationSQLiteRequest(t, a, http.MethodGet, "/api/lists/99", "", nil, http.StatusNotFound)
	validationSQLiteRequest(t, a, http.MethodDelete, "/api/lists/99", "", nil, http.StatusNotFound)
	personalListRequest(t, a, http.MethodPut, "/api/lists/99", personalListInput{Name: "Missing"}, http.StatusNotFound)
	for _, body := range []string{
		`{"version":12,"items":[],"personalLists":[{"id":1,"name":"Bad","mediaIds":[]}]}`,
		`{"version":13,"items":[],"nextListId":-1}`,
		`{"version":13,"items":[],"personalLists":[{"id":1,"name":"Bad","mediaIds":[999]}]}`,
		`{"version":13,"items":[],"personalLists":[{"id":1,"name":"A"},{"id":1,"name":"B"}]}`,
	} {
		for _, path := range []string{"/api/backup/preview", "/api/backup/restore"} {
			validationSQLiteRequest(t, a, http.MethodPost, path, "application/json", []byte(body), http.StatusUnprocessableEntity)
		}
	}
	after, _ := s.backupSnapshot()
	if !bytes.Equal(before, after) {
		t.Fatal("invalid input changed the snapshot")
	}
}

func mustPersonalListBackup(t *testing.T, s *store) []byte {
	t.Helper()
	data, err := s.backupSnapshot()
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func TestPersonalListFailuresRollBackListCountersMembershipAndMediaDeletion(t *testing.T) {
	s := validationSQLiteStore(t)
	a := &app{store: s}
	validationSQLiteRequest(t, a, http.MethodPost, "/api/backup/restore", "application/json", []byte(personalListSeed), http.StatusOK)
	personalListRequest(t, a, http.MethodPost, "/api/lists", personalListInput{Name: "Keep", MediaIDs: []int{1, 3, 2}}, http.StatusCreated)
	before, _ := s.backupSnapshot()
	if _, err := s.db.Exec(`CREATE TRIGGER reject_list_write BEFORE INSERT ON library_appearance BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END`); err != nil {
		t.Fatal(err)
	}
	personalListRequest(t, a, http.MethodPost, "/api/lists", personalListInput{Name: "No"}, http.StatusInternalServerError)
	personalListRequest(t, a, http.MethodPut, "/api/lists/1", personalListInput{Name: "No", MediaIDs: []int{2}}, http.StatusInternalServerError)
	for _, path := range []string{"/api/lists/1", "/api/media/1"} {
		validationSQLiteRequest(t, a, http.MethodDelete, path, "", nil, http.StatusInternalServerError)
	}
	validationSQLiteRequest(t, a, http.MethodPost, "/api/backup/restore", "application/json", []byte(personalListSeed), http.StatusInternalServerError)
	after, _ := s.backupSnapshot()
	if !bytes.Equal(before, after) {
		t.Fatal("failed writes changed in-memory list state")
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := newSQLiteStore(s.path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	after, _ = reopened.backupSnapshot()
	if !bytes.Equal(before, after) {
		t.Fatal("failed writes changed durable list state")
	}
	if _, err := reopened.db.Exec("DROP TRIGGER reject_list_write"); err != nil {
		t.Fatal(err)
	}
	validationSQLiteRequest(t, &app{store: reopened}, http.MethodDelete, "/api/media/1", "", nil, http.StatusNoContent)
	if !reflect.DeepEqual(reopened.listPersonalLists()[0].MediaIDs, []int{3, 2}) {
		t.Fatal("media deletion did not clean memberships in order")
	}
	if err := reopened.Close(); err != nil {
		t.Fatal(err)
	}
	verified, err := newSQLiteStore(s.path)
	if err != nil {
		t.Fatal(err)
	}
	defer verified.Close()
	if !reflect.DeepEqual(verified.listPersonalLists()[0].MediaIDs, []int{3, 2}) {
		t.Fatal("membership cleanup was not durable")
	}
}

func TestPersonalListsJSONFailureAndReadIsolation(t *testing.T) {
	s, err := newStore(filepath.Join(t.TempDir(), "media.json"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if _, err := s.savePersonalList(0, personalListInput{Name: "Empty"}); err != nil {
		t.Fatal(err)
	}
	path := s.path
	s.path = t.TempDir()
	if _, err := s.savePersonalList(0, personalListInput{Name: "No"}); err == nil {
		t.Fatal("unwritable store accepted a list")
	}
	if err := s.deletePersonalList(1); err == nil {
		t.Fatal("unwritable store accepted deletion")
	}
	s.path = path
	lists := s.listPersonalLists()
	lists[0].Name = "Not saved"
	if s.listPersonalLists()[0].Name != "Empty" || s.nextListID != 2 {
		t.Fatal("caller or failed write changed stored state")
	}
	reopened, err := newStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if reopened.listPersonalLists()[0].Name != "Empty" || reopened.nextListID != 2 {
		t.Fatal("failed JSON write changed durable state")
	}
}

func TestPersonalListsConcurrentCreationUsesDurableUniqueIDs(t *testing.T) {
	s := validationSQLiteStore(t)
	var wg sync.WaitGroup
	for index := range 12 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := s.savePersonalList(0, personalListInput{Name: fmt.Sprintf("List %d", index)}); err != nil {
				t.Error(err)
			}
			_ = s.listPersonalLists()
		}()
	}
	wg.Wait()
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := newSQLiteStore(s.path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if len(reopened.listPersonalLists()) != 12 || reopened.nextListID != 13 {
		t.Fatal("concurrent lists lost IDs or data")
	}
}

func TestPersonalListsStayPrivateWithoutQueuingCommunityPublication(t *testing.T) {
	s := communityTestStore(t)
	defer s.Close()
	p := communityTestBoundState(t, s, "http://community.example")
	original := cloneCommunity(s.community)
	list, err := s.savePersonalList(0, personalListInput{Name: "PRIVATE_LIST_NAME", Description: "PRIVATE_LIST_DESCRIPTION", MediaIDs: []int{8, 7}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.savePersonalList(list.ID, personalListInput{Name: "PRIVATE_LIST_CHANGED", MediaIDs: []int{7}}); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(original, s.community) {
		t.Fatal("private list changes altered publication state or queued public work")
	}
	preview := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/preview", communityTestConfiguration())
	if preview.Code != http.StatusOK {
		t.Fatal(preview.Body.String())
	}
	for _, secret := range []string{"PRIVATE_LIST_", "HIDDEN_TITLE_SENTINEL", "personalLists", "nextListId"} {
		if strings.Contains(preview.Body.String(), secret) {
			t.Fatalf("public preview leaked %s", secret)
		}
	}
	if err := s.deletePersonalList(list.ID); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(original, s.community) {
		t.Fatal("private list deletion altered publication state")
	}
}

func TestPersonalListsSchemaSevenUpgradeAndFailureAreAtomic(t *testing.T) {
	for _, conflict := range []bool{false, true} {
		t.Run(fmt.Sprint(conflict), func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "schema-seven.db")
			db, err := openSQLiteDatabase(path, "rwc")
			if err != nil {
				t.Fatal(err)
			}
			// Derive v7 only from the frozen v6 fixture, never current runtime DDL.
			ddl := strings.NewReplacer("BETWEEN 1 AND 11", "BETWEEN 1 AND 12", "user_version = 6", "user_version = 7").Replace(communitySchemaSixFixture)
			ddl += `CREATE TABLE community_publication (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), payload TEXT NOT NULL CHECK (json_valid(payload) AND json_type(payload) = 'object')); INSERT INTO store_meta VALUES (1,12,1,1,1); INSERT INTO app_preferences VALUES (1,'library'); INSERT INTO library_appearance (singleton) VALUES (1);`
			if _, err := db.Exec(ddl); err != nil {
				t.Fatal(err)
			}
			if conflict {
				if _, err := db.Exec("CREATE TABLE personal_lists (preserved TEXT)"); err != nil {
					t.Fatal(err)
				}
			}
			if err := db.Close(); err != nil {
				t.Fatal(err)
			}
			if conflict {
				if err := migrateSQLiteSchema(path); err == nil {
					t.Fatal("conflicting table unexpectedly upgraded")
				}
				db, err := openSQLiteDatabase(path, "ro")
				if err != nil {
					t.Fatal(err)
				}
				defer db.Close()
				var schema, version, temporary int
				if err := db.QueryRow("PRAGMA user_version").Scan(&schema); err != nil {
					t.Fatal(err)
				}
				if err := db.QueryRow("SELECT json_version FROM store_meta").Scan(&version); err != nil {
					t.Fatal(err)
				}
				if err := db.QueryRow("SELECT count(*) FROM sqlite_master WHERE name = 'store_meta_v7' OR name = 'personal_list_meta'").Scan(&temporary); err != nil {
					t.Fatal(err)
				}
				if schema != 7 || version != 12 || temporary != 0 {
					t.Fatal("failed migration left partial DDL")
				}
			} else {
				s, err := newSQLiteStore(path)
				if err != nil {
					t.Fatal(err)
				}
				defer s.Close()
				if s.getPreferences().StartPage != "library" || len(s.listPersonalLists()) != 0 || s.nextListID != 1 {
					t.Fatal("migration changed preferences or list defaults")
				}
				if _, err := s.savePersonalList(0, personalListInput{Name: "After upgrade"}); err != nil {
					t.Fatal(err)
				}
			}
			if _, err := os.Stat(path); err != nil {
				t.Fatal(err)
			}
		})
	}
}
