package main

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestListSharingMigrationFromProfileOnlySchema(t *testing.T) {
	path := filepath.Join(t.TempDir(), "hub.db")
	if err := os.WriteFile(path, nil, 0600); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(schema); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec("INSERT INTO profiles(handle,recovery_hash,creation_invite_hash,publisher_hash,generation,state,display_name) VALUES('retained',?,?,?,1,'active','Keep me')", credential(2001), credential(2002), credential(2003)); err != nil {
		t.Fatal(err)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	s, err := openStore(path, "https://community.example")
	if err != nil {
		t.Fatal(err)
	}
	var version, count int
	var name string
	if err = s.db.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != 2 {
		t.Fatalf("schema=%d: %v", version, err)
	}
	if err = s.db.QueryRow("SELECT display_name FROM profiles WHERE handle='retained'").Scan(&name); err != nil || name != "Keep me" {
		t.Fatalf("profile changed: %v", err)
	}
	if err = s.db.QueryRow("SELECT COUNT(*) FROM list_publishers").Scan(&count); err != nil || count != 0 {
		t.Fatal("migration activated sharing")
	}
	if err = s.close(); err != nil {
		t.Fatal(err)
	}
	rollback := filepath.Join(t.TempDir(), "rollback.db")
	if err = os.WriteFile(rollback, before, 0600); err != nil {
		t.Fatal(err)
	}
	old, err := sql.Open("sqlite", rollback)
	if err != nil {
		t.Fatal(err)
	}
	defer old.Close()
	if err = old.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != 1 {
		t.Fatalf("rollback source changed: %d %v", version, err)
	}
}

func TestListImageStagingExpiryAndActiveReference(t *testing.T) {
	f := fixture(t)
	o := createListOwner(t, f, 2101, 2102)
	a := decodeResponse[map[string]string](t, f.request("POST", "/api/list-publisher/assets", credential(2101), pngFixture(t, 3, 3), 200))["assetId"]
	b := decodeResponse[map[string]string](t, f.request("POST", "/api/list-publisher/assets", credential(2101), pngFixture(t, 4, 4), 200))["assetId"]
	input := listSnapshot(o.Generation, 1, 2103)
	input.Entries[0].CoverAssetID = a
	slug := credential(2104)
	f.request("PUT", "/api/list-publisher/lists/"+slug, credential(2101), input, 200)
	f.now = f.now.Add(25 * time.Hour)
	f.request("POST", "/api/list-publisher/assets", credential(2101), pngFixture(t, 5, 5), 200)
	var count int
	if err := f.store.db.QueryRow("SELECT COUNT(*) FROM list_assets WHERE asset_id=?", b).Scan(&count); err != nil || count != 0 {
		t.Fatal("expired staged asset retained")
	}
	f.request("GET", "/api/public/lists/"+slug+"/assets/"+a, credential(2103), nil, 200)
}

func TestListPublisherModerationRequiresRecoveryAfterRestore(t *testing.T) {
	f := fixture(t)
	o := createListOwner(t, f, 2201, 2202)
	slug := credential(2203)
	f.request("PUT", "/api/list-publisher/lists/"+slug, credential(2201), listSnapshot(o.Generation, 1, 2204), 200)
	if err := f.store.moderateListPublisher(context.Background(), o.PublisherID, "suspend"); err != nil {
		t.Fatal(err)
	}
	f.request("GET", "/api/public/lists/"+slug, credential(2204), nil, 404)
	if err := f.store.moderateListPublisher(context.Background(), o.PublisherID, "restore"); err != nil {
		t.Fatal(err)
	}
	f.request("GET", "/api/list-publisher/status", credential(2201), nil, 401)
	f.request("POST", "/api/list-publisher/recover", "", listPublisherRecovery{o.PublisherID, credential(2202), credential(2211), credential(2212)}, 200)
	f.request("GET", "/api/public/lists/"+slug, credential(2204), nil, 404)
}
