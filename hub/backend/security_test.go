package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"hash/crc32"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestStrictHTTPInputAndPaginationBounds(t *testing.T) {
	f := fixture(t)
	f.create("input-reader", 1, 2)
	snap := baseSnapshot(1, 1)
	encoded, err := json.Marshal(snap)
	if err != nil {
		t.Fatal(err)
	}
	unknown := strings.TrimSuffix(string(encoded), "}") + `,"privateNotes":"PRIVATE_SENTINEL"}`
	f.request("PUT", "/api/publisher/snapshot", credential(1), unknown, 400)
	duplicate := strings.TrimSuffix(string(encoded), "}") + `,"revision":99}`
	f.request("PUT", "/api/publisher/snapshot", credential(1), duplicate, 400)
	f.request("PUT", "/api/publisher/snapshot", credential(1), string(encoded)+`{}`, 400)
	f.request("PUT", "/api/publisher/snapshot", credential(1), "null", 400)
	f.request("PUT", "/api/publisher/snapshot", credential(1), strings.Repeat(" ", maxSnapshotBytes+1), 413)
	f.request("POST", "/api/publisher/assets", credential(1), bytes.Repeat([]byte{'x'}, maxImageBytes+1), 413)
	f.request("POST", "/api/publisher/assets", credential(1), []byte(`<svg onload="alert(1)"/>`), 400)
	for _, query := range []string{"page=0", "page=10001", "pageSize=49", "pageSize=-1", "page=1&page=2", "unknown=true", "q=" + url.QueryEscape(strings.Repeat("é", 201)), "q=%zz"} {
		f.request("GET", "/api/public/profiles?"+query, "", nil, 400)
	}
	for _, mutation := range []func(*snapshot){
		func(s *snapshot) { s.SchemaVersion = 2 },
		func(s *snapshot) { s.Entries = nil },
		func(s *snapshot) { s.FavoriteKeys = nil },
		func(s *snapshot) { s.Entries[1].Key = s.Entries[0].Key },
		func(s *snapshot) { s.FavoriteKeys = []string{"not_shared"} },
		func(s *snapshot) { s.FavoriteKeys = []string{"opaque_A", "opaque_A"} },
		func(s *snapshot) { s.Options.ShareStatus = false },
		func(s *snapshot) { s.Options.ShareRating = false },
		func(s *snapshot) { s.Options.ShareFavorites = false },
		func(s *snapshot) { s.Entries[0].Title = strings.Repeat("界", 201) },
		func(s *snapshot) { s.Entries[0].CoverAssetID = strings.Repeat("a", 64) },
	} {
		invalid := baseSnapshot(1, 1)
		mutation(&invalid)
		f.request("PUT", "/api/publisher/snapshot", credential(1), invalid, 400)
	}
	f.request("PUT", "/api/publisher/snapshot", credential(1), snap, 200)
	for _, query := range []string{"type=unknown", "status=unknown", "favorites=1", "pageSize=0"} {
		f.request("GET", "/api/public/profiles/input-reader/entries?"+query, "", nil, 400)
	}
	r := httptest.NewRequest(http.MethodPut, "/api/publisher/snapshot", bytes.NewReader(encoded))
	r.Header.Set("Authorization", "Bearer "+credential(1))
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Origin", "https://attacker.example")
	w := httptest.NewRecorder()
	f.api.ServeHTTP(w, r)
	if w.Code != 403 {
		t.Fatal("browser-origin publication was accepted")
	}
	if _, err := f.store.profile(context.Background(), "input-reader"); err != nil {
		t.Fatal("invalid input erased the last valid snapshot")
	}
}

func TestImageDimensionsCheckedBeforeDecode(t *testing.T) {
	original := pngFixture(t, 1, 1)
	for _, dimensions := range [][2]uint32{{4097, 1}, {2049, 2049}, {1, 0}} {
		data := bytes.Clone(original)
		binary.BigEndian.PutUint32(data[16:20], dimensions[0])
		binary.BigEndian.PutUint32(data[20:24], dimensions[1])
		binary.BigEndian.PutUint32(data[29:33], crc32.ChecksumIEEE(data[12:29]))
		if _, err := normalizeImage(data); err == nil {
			t.Fatalf("accepted unsafe dimensions: %v", dimensions)
		}
	}
	if _, err := normalizeImage(original[:len(original)/2]); err == nil {
		t.Fatal("accepted truncated image")
	}
}

func TestInviteExpirationOneUseAndFailedDelivery(t *testing.T) {
	f := fixture(t)
	var rejected string
	err := f.store.issueInvite(context.Background(), time.Hour, func(value string) error { rejected = value; return errors.New("cannot deliver") })
	if err == nil {
		t.Fatal("delivery error must abort invite creation")
	}
	hash, _ := verifier(rejected)
	var count int
	if err := f.store.db.QueryRow("SELECT COUNT(*) FROM invites WHERE verifier=?", hash).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatal("undelivered invite persisted")
	}
	code := f.invite()
	f.now = f.now.Add(time.Hour)
	f.request("POST", "/api/publisher/profiles", "", createRequest{code, "expired-reader", credential(1), credential(2)}, 400)
	fresh := f.invite()
	f.reopen()
	f.request("POST", "/api/publisher/profiles", "", createRequest{fresh, "fresh-reader", credential(3), credential(4)}, 201)
	f.request("POST", "/api/publisher/profiles", "", createRequest{fresh, "reused-reader", credential(5), credential(6)}, 400)
}

func TestRecoveryPersistenceFailureDoesNotRetireOwner(t *testing.T) {
	f := fixture(t)
	f.create("rollback-owner", 1, 2)
	asset := decodeResponse[map[string]string](t, f.request("POST", "/api/publisher/assets", credential(1), pngFixture(t, 2, 2), 200))["assetId"]
	snap := baseSnapshot(1, 1)
	snap.Profile.AvatarAssetID = asset
	f.request("PUT", "/api/publisher/snapshot", credential(1), snap, 200)
	if _, err := f.store.db.Exec(`CREATE TRIGGER deny_rotation BEFORE UPDATE OF publisher_hash ON profiles BEGIN SELECT RAISE(ABORT,'fixture rotation failure'); END`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.recover(context.Background(), recoverRequest{"rollback-owner", credential(2), credential(3), credential(20)}); err == nil {
		t.Fatal("expected rotation failure")
	}
	f.reopen()
	hash, _ := verifier(credential(1))
	status, err := f.store.status(context.Background(), hash)
	if err != nil || status.Generation != 1 || status.Revision != 1 {
		t.Fatalf("failed recovery invalidated owner: %+v %v", status, err)
	}
	f.request("GET", "/api/public/profiles/rollback-owner/assets/"+asset, "", nil, 200)
	newHash, _ := verifier(credential(3))
	if _, err := f.store.status(context.Background(), newHash); err == nil {
		t.Fatal("uncommitted credential was usable")
	}
}

func TestOperatorSecretOutputAndSafeConfiguration(t *testing.T) {
	path := filepath.Join(t.TempDir(), "invite")
	code := credential(1)
	if err := writeInviteFile(path, code); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0600 {
		t.Fatalf("invite permissions: %o", info.Mode().Perm())
	}
	data, err := os.ReadFile(path)
	if err != nil || string(data) != code+"\n" {
		t.Fatal("unexpected protected invite file format")
	}
	if err := writeInviteFile(path, credential(2)); err == nil {
		t.Fatal("invite file was overwritten")
	}
	cases := []struct {
		env   map[string]string
		valid bool
	}{
		{map[string]string{"PUBLIC_ORIGIN": "https://community.example"}, true},
		{map[string]string{"PUBLIC_ORIGIN": "http://localhost:8080"}, false},
		{map[string]string{"PUBLIC_ORIGIN": "http://localhost:8080", "PUBLIC_ALLOW_HTTP": "true"}, true},
		{map[string]string{"PUBLIC_ORIGIN": "https://user:secret@community.example"}, false},
		{map[string]string{"PUBLIC_ORIGIN": "https://community.example/path"}, false},
		{map[string]string{"PUBLIC_ORIGIN": "https://community.example?token=secret"}, false},
		{map[string]string{"PUBLIC_ORIGIN": "https://community.example#fragment"}, false},
		{map[string]string{"PUBLIC_ORIGIN": "https://community.example", "PORT": "0"}, false},
		{map[string]string{"PUBLIC_ORIGIN": "https://community.example", "PUBLIC_ALLOW_HTTP": "yes"}, false},
		{map[string]string{}, false},
	}
	for _, tc := range cases {
		_, err := loadConfig(func(key string) string { return tc.env[key] })
		if (err == nil) != tc.valid {
			t.Fatalf("unexpected config acceptance: %v", tc.env)
		}
	}
	unsafe := filepath.Join(t.TempDir(), "unsafe.db")
	if err := os.WriteFile(unsafe, nil, 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := openStore(unsafe, "https://community.example"); err == nil {
		t.Fatal("accepted public-readable credential database")
	}
}

func TestRateLimitsAreBoundedAndExpire(t *testing.T) {
	now := time.Date(2026, 11, 13, 0, 0, 0, 0, time.UTC)
	r := newRateLimiter(2, 2)
	r.now = func() time.Time { return now }
	if !r.allow("a") || !r.allow("a") || r.allow("a") {
		t.Fatal("per-identity limit is not enforced")
	}
	if !r.allow("b") || r.allow("c") || len(r.windows) != 2 {
		t.Fatal("limiter storage is not bounded")
	}
	now = now.Add(time.Minute)
	if !r.allow("c") || len(r.windows) > 2 {
		t.Fatal("expired limiter entries were not reclaimed")
	}
}

func TestFailedDeletionKeepsProjectionAndDoesNotIssueReceipt(t *testing.T) {
	f := fixture(t)
	f.create("delete-rollback", 1, 2)
	f.request("PUT", "/api/publisher/snapshot", credential(1), baseSnapshot(1, 1), 200)
	if _, err := f.store.db.Exec(`CREATE TRIGGER deny_delete BEFORE UPDATE OF publisher_hash ON profiles BEGIN SELECT RAISE(ABORT,'fixture deletion failure'); END`); err != nil {
		t.Fatal(err)
	}
	hash, _ := verifier(credential(1))
	if _, err := f.store.remove(context.Background(), hash); err == nil {
		t.Fatal("expected deletion persistence failure")
	}
	f.reopen()
	if _, err := f.store.profile(context.Background(), "delete-rollback"); err != nil {
		t.Fatal("failed deletion erased the public projection")
	}
	status, err := f.store.status(context.Background(), hash)
	if err != nil || status.Generation != 1 || status.Revision != 1 {
		t.Fatalf("failed deletion retired publication authority: %+v %v", status, err)
	}
	var tokenState string
	if err := f.store.db.QueryRow("SELECT status FROM publisher_tokens WHERE verifier=?", hash).Scan(&tokenState); err != nil {
		t.Fatal(err)
	}
	if tokenState != "current" {
		t.Fatal("failed deletion persisted a false deletion receipt")
	}
}

func TestImageQuotaIsTransactionalAndDeduplicates(t *testing.T) {
	f := fixture(t)
	f.create("quota-reader", 1, 2)
	hash, _ := verifier(credential(1))
	asset, err := normalizeImage(pngFixture(t, 1, 1))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.saveAsset(context.Background(), hash, asset); err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.db.Exec(`WITH RECURSIVE fixtures(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM fixtures WHERE n<?)
 INSERT INTO assets(profile_id,generation,asset_id,mime,data,created_at)
 SELECT 1,1,printf('%064x',n),'image/png',x'00',? FROM fixtures`, maxAssets-1, f.now.Unix()); err != nil {
		t.Fatal(err)
	}
	if id, err := f.store.saveAsset(context.Background(), hash, asset); err != nil || id != asset.ID {
		t.Fatal("idempotent asset retry failed at quota")
	}
	other, err := normalizeImage(pngFixture(t, 2, 1))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.saveAsset(context.Background(), hash, other); err == nil {
		t.Fatal("profile image quota was not enforced")
	}
	var count int
	if err := f.store.db.QueryRow("SELECT COUNT(*) FROM assets WHERE asset_id=?", other.ID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatal("rejected image persisted despite quota")
	}
}
