package main

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

// Frozen v6 schema: upgrade coverage must not silently inherit the current DDL.
const communitySchemaSixFixture = `
CREATE TABLE store_meta (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  json_version INTEGER NOT NULL CHECK (json_version BETWEEN 1 AND 11),
  next_media_id INTEGER NOT NULL CHECK (next_media_id > 0),
  next_job_id INTEGER NOT NULL CHECK (next_job_id > 0),
  next_activity_id INTEGER NOT NULL CHECK (next_activity_id > 0)
);
CREATE TABLE media (
  id INTEGER PRIMARY KEY CHECK (id > 0),
  position INTEGER NOT NULL UNIQUE CHECK (position >= 0),
  payload TEXT NOT NULL CHECK (json_valid(payload) AND coalesce(json_type(payload, '$.id'), '') = 'integer' AND json_extract(payload, '$.id') = id)
);
CREATE TABLE sync_jobs (
  id INTEGER PRIMARY KEY CHECK (id > 0),
  media_id INTEGER NOT NULL CHECK (media_id > 0),
  position INTEGER NOT NULL UNIQUE CHECK (position >= 0),
  payload TEXT NOT NULL CHECK (json_valid(payload) AND coalesce(json_type(payload, '$.id'), '') = 'integer' AND json_extract(payload, '$.id') = id AND coalesce(json_type(payload, '$.mediaId'), '') = 'integer' AND json_extract(payload, '$.mediaId') = media_id)
);
CREATE TABLE activities (
  id INTEGER PRIMARY KEY CHECK (id > 0),
  media_id INTEGER NOT NULL CHECK (media_id >= 0),
  position INTEGER NOT NULL UNIQUE CHECK (position >= 0),
  payload TEXT NOT NULL CHECK (json_valid(payload) AND coalesce(json_type(payload, '$.id'), '') = 'integer' AND json_extract(payload, '$.id') = id AND coalesce(json_extract(payload, '$.mediaId'), 0) = media_id)
);
CREATE TABLE favorites (
  media_id INTEGER PRIMARY KEY CHECK (media_id > 0),
  position INTEGER NOT NULL UNIQUE CHECK (position >= 0),
  FOREIGN KEY (media_id) REFERENCES media(id) ON DELETE RESTRICT
);
CREATE TABLE top_nine (
  media_id INTEGER PRIMARY KEY CHECK (media_id > 0),
  position INTEGER NOT NULL UNIQUE CHECK (position BETWEEN 0 AND 62),
  FOREIGN KEY (media_id) REFERENCES favorites(media_id) ON DELETE RESTRICT
);
CREATE TABLE app_preferences (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  start_page TEXT NOT NULL DEFAULT 'overview' CHECK (start_page IN ('overview', 'library', 'monthly_log', 'activity'))
);
CREATE TABLE library_appearance (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  banner_content_type TEXT NOT NULL DEFAULT '' CHECK (banner_content_type IN ('', 'image/jpeg', 'image/png', 'image/webp', 'image/gif')),
  banner_data BLOB NOT NULL DEFAULT X'' CHECK (length(banner_data) <= 8388608),
  avatar_content_type TEXT NOT NULL DEFAULT '' CHECK (avatar_content_type IN ('', 'image/jpeg', 'image/png', 'image/webp', 'image/gif')),
  avatar_data BLOB NOT NULL DEFAULT X'' CHECK (length(avatar_data) <= 4194304),
  CHECK ((banner_content_type = '') = (length(banner_data) = 0)),
  CHECK ((avatar_content_type = '') = (length(avatar_data) = 0))
);
PRAGMA user_version = 6;
`

func createCommunitySchemaSixFixture(t *testing.T) (string, persistedStore) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "schema-six.db")
	if err := os.WriteFile(path, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	db, err := openSQLiteDatabase(path, "rw")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := configureSQLiteRuntime(db); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(communitySchemaSixFixture); err != nil {
		t.Fatal(err)
	}
	png := append([]byte("\x89PNG\r\n\x1a\n"), bytes.Repeat([]byte{0}, 64)...)
	snapshot := persistedStore{
		Version: 11,
		Items: []Media{
			{ID: 7, Title: "Preserved book", Type: "book", Status: "completed", Notes: "Private note", PlayedOnPlatforms: []string{}, CatalogPlatforms: []string{}},
			{ID: 9, Title: "Preserved game", Type: "game", Status: "planned", PlayedOnPlatforms: []string{"PC"}, CatalogPlatforms: []string{"Steam"}},
		},
		SyncJobs:         []syncJob{{ID: 12, MediaID: 91, Operation: syncDelete}},
		Activities:       []Activity{{ID: 15, MediaID: 120, Title: "Deleted title"}},
		FavoriteMediaIDs: []int{9, 7},
		TopNineMediaIDs:  []int{7},
		Appearance: libraryAppearance{
			BannerContentType: "image/png", BannerData: png,
			AvatarContentType: "image/png", AvatarData: append([]byte(nil), png...),
		},
		Preferences:    &appPreferences{StartPage: "activity"},
		NextID:         141,
		NextJobID:      30,
		NextActivityID: 40,
	}
	tx, err := db.BeginTx(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	// Keep fixture writes independent of tables introduced after schema 6.
	if _, err := tx.Exec("INSERT INTO store_meta VALUES (1, ?, ?, ?, ?)", snapshot.Version, snapshot.NextID, snapshot.NextJobID, snapshot.NextActivityID); err != nil {
		t.Fatal(err)
	}
	for position, item := range snapshot.Items {
		payload, err := json.Marshal(item)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := tx.Exec("INSERT INTO media VALUES (?, ?, ?)", item.ID, position, string(payload)); err != nil {
			t.Fatal(err)
		}
	}
	for position, job := range snapshot.SyncJobs {
		payload, err := json.Marshal(job)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := tx.Exec("INSERT INTO sync_jobs VALUES (?, ?, ?, ?)", job.ID, job.MediaID, position, string(payload)); err != nil {
			t.Fatal(err)
		}
	}
	for position, activity := range snapshot.Activities {
		payload, err := json.Marshal(activity)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := tx.Exec("INSERT INTO activities VALUES (?, ?, ?, ?)", activity.ID, activity.MediaID, position, string(payload)); err != nil {
			t.Fatal(err)
		}
	}
	for position, id := range snapshot.FavoriteMediaIDs {
		if _, err := tx.Exec("INSERT INTO favorites VALUES (?, ?)", id, position); err != nil {
			t.Fatal(err)
		}
	}
	for position, id := range snapshot.TopNineMediaIDs {
		if _, err := tx.Exec("INSERT INTO top_nine VALUES (?, ?)", id, position); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := tx.Exec("INSERT INTO app_preferences VALUES (1, ?)", snapshot.Preferences.StartPage); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec("INSERT INTO library_appearance VALUES (1, ?, ?, ?, ?)", snapshot.Appearance.BannerContentType, snapshot.Appearance.BannerData, snapshot.Appearance.AvatarContentType, snapshot.Appearance.AvatarData); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	snapshot.Version = persistedStoreVersion
	snapshot.PersonalLists = []personalList{}
	snapshot.NextListID = 1
	return path, snapshot
}

func TestCommunitySQLiteSchemaSixUpgradePreservesSnapshotWithoutEnablingPublication(t *testing.T) {
	path, expected := createCommunitySchemaSixFixture(t)
	s, err := newSQLiteStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	var schema, version, rows, temporary int
	for query, target := range map[string]*int{
		"PRAGMA user_version": &schema,
		"SELECT json_version FROM store_meta WHERE singleton = 1":         &version,
		"SELECT count(*) FROM community_publication":                      &rows,
		"SELECT count(*) FROM sqlite_master WHERE name = 'store_meta_v6'": &temporary,
	} {
		if err := s.db.QueryRow(query).Scan(target); err != nil {
			t.Fatal(err)
		}
	}
	if schema != sqliteSchemaVersion || version != persistedStoreVersion || rows != 0 || temporary != 0 {
		t.Fatalf("upgrade metadata: schema=%d version=%d rows=%d temporary=%d", schema, version, rows, temporary)
	}
	s.mu.Lock()
	if !reflect.DeepEqual(s.snapshotLocked(), expected) {
		s.mu.Unlock()
		t.Fatal("upgrade changed media, history, queues, customization, preferences, counters, or nil publication state")
	}
	err = s.persistLocked()
	s.mu.Unlock()
	if err != nil {
		t.Fatalf("persist upgraded JSON version: %v", err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := loadSQLiteSnapshot(path)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(reopened, expected) {
		t.Fatal("upgraded state changed after restart")
	}
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("operational database permissions must be 0600: %v", err)
	}
	exported, err := exportSQLiteSnapshot(path)
	if err != nil {
		t.Fatal(err)
	}
	var portable map[string]json.RawMessage
	if err := json.Unmarshal(exported, &portable); err != nil {
		t.Fatal(err)
	}
	if _, exists := portable["community"]; exists {
		t.Fatal("legacy store acquired portable publication state without consent")
	}
}

func TestCommunitySQLiteFailedSchemaSixUpgradeRollsBackMetadataAndDDL(t *testing.T) {
	path, expected := createCommunitySchemaSixFixture(t)
	db, err := openSQLiteDatabase(path, "rw")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("CREATE TABLE community_publication (preserved TEXT); INSERT INTO community_publication VALUES ('keep')"); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	if err := migrateSQLiteSchema(path); err == nil {
		t.Fatal("conflicting publication table unexpectedly migrated")
	}
	db, err = openSQLiteDatabase(path, "ro")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var schema, version, nextID, temporary int
	for query, target := range map[string]*int{
		"PRAGMA user_version": &schema,
		"SELECT json_version FROM store_meta WHERE singleton = 1":         &version,
		"SELECT next_media_id FROM store_meta WHERE singleton = 1":        &nextID,
		"SELECT count(*) FROM sqlite_master WHERE name = 'store_meta_v6'": &temporary,
	} {
		if err := db.QueryRow(query).Scan(target); err != nil {
			t.Fatal(err)
		}
	}
	var preserved string
	if err := db.QueryRow("SELECT preserved FROM community_publication").Scan(&preserved); err != nil {
		t.Fatal(err)
	}
	items, err := readSQLiteMedia(db)
	if err != nil {
		t.Fatal(err)
	}
	if schema != 6 || version != 11 || nextID != expected.NextID || temporary != 0 || preserved != "keep" || !reflect.DeepEqual(items, expected.Items) {
		t.Fatal("failed upgrade changed metadata, DDL, conflicting table, or records")
	}
}

func communitySQLitePublicationFixture(t *testing.T, snapshot persistedStore) *communityState {
	t.Helper()
	state := &communityState{
		Configuration: communityConfiguration{
			Handle: "sqlite-reader", DisplayName: "Public reader", Bio: "Public bio",
			Scope: "selected", SelectedMediaIDs: []int{7},
			ShareStatus: true, ShareRating: true, ShareFavorites: true,
		},
		HubURL:            "https://hub.example",
		Armed:             true,
		State:             "pending",
		PublisherToken:    strings.Repeat("a", 64),
		RecoveryToken:     strings.Repeat("b", 64),
		KeySalt:           strings.Repeat("c", 64),
		InviteCode:        "synthetic-invitation",
		ProfileID:         42,
		Generation:        3,
		Revision:          11,
		Epoch:             8,
		Action:            "snapshot",
		Attempts:          2,
		NextAttempt:       time.Date(2026, time.November, 1, 12, 30, 0, 0, time.UTC),
		LastPublishedAt:   "2026-11-01T12:00:00Z",
		LastError:         "Publication temporarily unavailable.",
		PublicURL:         "https://hub.example/u/sqlite-reader",
		AvatarData:        communityTestImage(t),
		AvatarContentType: "image/png",
		AssetIDs:          map[string]string{"synthetic-avatar": strings.Repeat("d", 64)},
	}
	projection, _, err := communityProjection(state.Configuration, state.KeySalt, snapshot.Items, snapshot.FavoriteMediaIDs)
	if err != nil {
		t.Fatal(err)
	}
	projection.Generation = state.Generation
	projection.Revision = state.Revision
	state.Prepared, err = json.Marshal(projection)
	if err != nil {
		t.Fatal(err)
	}
	state.DesiredHash, err = communityProjectionHash(state.Configuration, state.KeySalt, snapshot.Items, snapshot.FavoriteMediaIDs, state.AvatarData)
	if err != nil {
		t.Fatal(err)
	}
	return state
}

func TestCommunitySQLiteCredentialsAndQueuedWorkSurviveRestartButNotPortableExport(t *testing.T) {
	path, expected := createCommunitySchemaSixFixture(t)
	s, err := newSQLiteStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	expected.Community = communitySQLitePublicationFixture(t, expected)
	s.mu.Lock()
	s.community = cloneCommunity(expected.Community)
	err = s.persistLocked()
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := newSQLiteStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	reopened.mu.RLock()
	equal := reflect.DeepEqual(reopened.snapshotLocked(), expected)
	reopened.mu.RUnlock()
	if !equal {
		t.Fatal("restart changed the credential binding, queued work, or existing snapshot")
	}
	var payload string
	if err := reopened.db.QueryRow("SELECT payload FROM community_publication WHERE singleton = 1").Scan(&payload); err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{expected.Community.PublisherToken, expected.Community.RecoveryToken, expected.Community.KeySalt, expected.Community.InviteCode} {
		if !strings.Contains(payload, secret) {
			t.Fatal("private operational state lost a required credential")
		}
	}
	exported, err := exportSQLiteSnapshot(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{expected.Community.PublisherToken, expected.Community.RecoveryToken, expected.Community.InviteCode} {
		if bytes.Contains(exported, []byte(secret)) {
			t.Fatal("portable export contains a publication secret")
		}
	}
	portable, err := decodeSQLiteImport(exported)
	if err != nil {
		t.Fatal(err)
	}
	disarmed := &communityState{
		Configuration:     expected.Community.Configuration,
		State:             "paused",
		AvatarData:        append([]byte(nil), expected.Community.AvatarData...),
		AvatarContentType: expected.Community.AvatarContentType,
		KeySalt:           expected.Community.KeySalt,
	}
	if !reflect.DeepEqual(portable.Community, disarmed) {
		t.Fatal("portable export retained credentials, queued work, or an armed binding")
	}
	portable.Community = expected.Community
	if !reflect.DeepEqual(portable, expected) {
		t.Fatal("portable export changed non-community data")
	}
	operational, err := loadSQLiteSnapshot(path)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(operational, expected) {
		t.Fatal("portable export modified the operational credential binding")
	}
	operational.Community = nil
	if err := replaceSQLiteSnapshot(reopened.db, operational); err != nil {
		t.Fatal(err)
	}
	var rows int
	if err := reopened.db.QueryRow("SELECT count(*) FROM community_publication").Scan(&rows); err != nil || rows != 0 {
		t.Fatalf("nil publication must remove the singleton row: rows=%d err=%v", rows, err)
	}
	if err := reopened.Close(); err != nil {
		t.Fatal(err)
	}
	withoutPublication, err := loadSQLiteSnapshot(path)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(withoutPublication, operational) {
		t.Fatal("nil publication replacement changed existing records or survived as a row")
	}
}

func TestCommunitySQLiteLatePublicationWriteFailureRollsBackWholeSnapshot(t *testing.T) {
	path, original := createCommunitySchemaSixFixture(t)
	s, err := newSQLiteStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	original.Community = communitySQLitePublicationFixture(t, original)
	if err := replaceSQLiteSnapshot(s.db, original); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.Exec(`CREATE TRIGGER reject_community_publication BEFORE INSERT ON community_publication
BEGIN SELECT RAISE(ABORT, 'synthetic publication failure'); END`); err != nil {
		t.Fatal(err)
	}
	encoded, err := json.Marshal(original)
	if err != nil {
		t.Fatal(err)
	}
	var changed persistedStore
	if err := json.Unmarshal(encoded, &changed); err != nil {
		t.Fatal(err)
	}
	changed.Items[0].Title = "Must roll back"
	changed.SyncJobs = append(changed.SyncJobs, syncJob{ID: 30, MediaID: 140, Operation: syncDelete})
	changed.Activities = append(changed.Activities, Activity{ID: 40, MediaID: 140, Title: "Must roll back"})
	changed.NextID++
	changed.NextJobID++
	changed.NextActivityID++
	changed.FavoriteMediaIDs = []int{7}
	changed.Preferences.StartPage = "library"
	changed.Community.PublisherToken = strings.Repeat("e", 64)
	changed.Community.Revision++
	changed.Community.Epoch++
	changed.Community.Prepared = []byte(`{"replacement":"must not commit"}`)
	if err := replaceSQLiteSnapshot(s.db, changed); err == nil {
		t.Fatal("publication write failure unexpectedly committed")
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := loadSQLiteSnapshot(path)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(reopened, original) {
		t.Fatal("failed publication write committed partial records, counters, credentials, or work")
	}
}

func TestCommunitySQLiteRejectsMalformedAndInvalidPublicationState(t *testing.T) {
	path, snapshot := createCommunitySchemaSixFixture(t)
	s, err := newSQLiteStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	for _, invalid := range []string{"not-json", "null", "[]", `"text"`, "7"} {
		if _, err := s.db.Exec("INSERT INTO community_publication (singleton, payload) VALUES (1, ?)", invalid); err == nil {
			t.Fatal("publication table accepted a non-object JSON payload")
		}
	}
	if _, err := s.db.Exec("INSERT INTO community_publication (singleton, payload) VALUES (2, '{}')"); err == nil {
		t.Fatal("publication table accepted a non-singleton key")
	}
	snapshot.Community = communitySQLitePublicationFixture(t, snapshot)
	if err := replaceSQLiteSnapshot(s.db, snapshot); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.Exec("INSERT INTO community_publication (singleton, payload) VALUES (1, '{}')"); err == nil {
		t.Fatal("publication table accepted a second singleton")
	}
	if _, err := s.db.Exec(`UPDATE community_publication SET payload = json_set(payload, '$.unexpectedPrivateField', true)`); err != nil {
		t.Fatal(err)
	}
	if _, err := loadSQLiteSnapshot(path); err == nil {
		t.Fatal("SQLite publication loader accepted an unknown field")
	}
	snapshot.Community.PublisherToken = "invalid"
	data, err := json.Marshal(snapshot)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := decodeSQLiteImport(data); err == nil {
		t.Fatal("SQLite import skipped publication credential validation")
	}
	snapshot.Community.PublisherToken = strings.Repeat("a", 64)
	snapshot.Community.Configuration.SelectedMediaIDs = []int{999}
	data, err = json.Marshal(snapshot)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := decodeSQLiteImport(data); err == nil {
		t.Fatal("SQLite import accepted publication selections missing from the Library")
	}
}
