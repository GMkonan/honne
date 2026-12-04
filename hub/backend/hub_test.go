package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"log/slog"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type hubFixture struct {
	t     *testing.T
	store *store
	api   *api
	path  string
	now   time.Time
}

func fixture(t *testing.T) *hubFixture {
	t.Helper()
	f := &hubFixture{t: t, path: filepath.Join(t.TempDir(), "hub.db"), now: time.Date(2026, 11, 13, 12, 0, 0, 0, time.UTC)}
	f.reopen()
	t.Cleanup(func() {
		if f.store != nil {
			_ = f.store.close()
		}
	})
	return f
}

func (f *hubFixture) reopen() {
	f.t.Helper()
	if f.store != nil {
		if err := f.store.close(); err != nil {
			f.t.Fatal(err)
		}
	}
	s, err := openStore(f.path, "https://community.example")
	if err != nil {
		f.t.Fatal(err)
	}
	s.now = func() time.Time { return f.now }
	f.store = s
	f.api = newAPI(s, slog.New(slog.NewTextHandler(io.Discard, nil)), nil)
}

func credential(n int) string { return fmt.Sprintf("%064x", n) }

func (f *hubFixture) invite() string {
	f.t.Helper()
	var code string
	if err := f.store.issueInvite(context.Background(), time.Hour, func(value string) error { code = value; return nil }); err != nil {
		f.t.Fatal(err)
	}
	return code
}

func (f *hubFixture) request(method, path, token string, body any, want int) *httptest.ResponseRecorder {
	f.t.Helper()
	var reader io.Reader
	media := "application/json"
	switch value := body.(type) {
	case []byte:
		reader = bytes.NewReader(value)
		media = "image/png"
	case string:
		reader = strings.NewReader(value)
	case nil:
	default:
		encoded, err := json.Marshal(value)
		if err != nil {
			f.t.Fatal(err)
		}
		reader = bytes.NewReader(encoded)
	}
	r := httptest.NewRequest(method, path, reader)
	if body != nil {
		r.Header.Set("Content-Type", media)
	}
	if token != "" {
		r.Header.Set("Authorization", "Bearer "+token)
	}
	w := httptest.NewRecorder()
	f.api.ServeHTTP(w, r)
	if w.Code != want {
		f.t.Fatalf("%s %s: status %d, want %d: %s", method, path, w.Code, want, w.Body.String())
	}
	if w.Header().Get("Cache-Control") != "no-store" {
		f.t.Fatal("missing private cache policy")
	}
	return w
}

func decodeResponse[T any](t *testing.T, w *httptest.ResponseRecorder) T {
	t.Helper()
	var value T
	if err := json.Unmarshal(w.Body.Bytes(), &value); err != nil {
		t.Fatal(err)
	}
	return value
}

func (f *hubFixture) create(handle string, pub, recovery int) binding {
	f.t.Helper()
	w := f.request("POST", "/api/publisher/profiles", "", createRequest{f.invite(), handle, credential(pub), credential(recovery)}, 201)
	return decodeResponse[binding](f.t, w)
}

func pngFixture(t *testing.T, width, height int) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, width, height))
	img.Set(0, 0, color.NRGBA{R: 220, G: 120, B: 190, A: 255})
	var data bytes.Buffer
	if err := png.Encode(&data, img); err != nil {
		t.Fatal(err)
	}
	return data.Bytes()
}

func baseSnapshot(generation, revision int64) snapshot {
	rating := 8
	return snapshot{SchemaVersion: 1, Generation: generation, Revision: revision,
		Profile:      identity{DisplayName: "Étoile Reader", Bio: "A public collection."},
		Options:      shareOptions{true, true, true},
		Entries:      []snapshotEntry{{Key: "opaque_A", Title: "Éclat 100%", Type: "book", Status: "completed", Rating: &rating}, {Key: "opaque_B", Title: "Beta", Type: "anime", Status: "planned"}},
		FavoriteKeys: []string{"opaque_A"}}
}

func TestPublicationReplacementAssetsPrivacyAndRestart(t *testing.T) {
	f := fixture(t)
	invite := f.invite()
	req := createRequest{invite, "reader-one", credential(1), credential(2)}
	created := decodeResponse[binding](t, f.request("POST", "/api/publisher/profiles", "", req, 201))
	if created.Generation != 1 || created.PublicURL != "https://community.example/u/reader-one" {
		t.Fatalf("unexpected binding: %+v", created)
	}
	retry := decodeResponse[binding](t, f.request("POST", "/api/publisher/profiles", "", req, 200))
	if retry != created {
		t.Fatal("lost-response create changed identity")
	}
	f.request("GET", "/api/public/profiles/reader-one", "", nil, 404)
	f.request("POST", "/api/publisher/profiles", "", createRequest{invite, "second-one", credential(3), credential(4)}, 400)
	f.create("other-owner", 5, 6)
	imageBytes := append(pngFixture(t, 3, 2), []byte("PRIVATE_IMAGE_METADATA")...)
	asset := decodeResponse[map[string]string](t, f.request("POST", "/api/publisher/assets", credential(1), imageBytes, 200))["assetId"]
	if !hexPattern.MatchString(asset) {
		t.Fatal("invalid canonical asset id")
	}
	if again := decodeResponse[map[string]string](t, f.request("POST", "/api/publisher/assets", credential(1), imageBytes, 200))["assetId"]; again != asset {
		t.Fatal("image normalization is not deterministic")
	}
	assetPath := "/api/public/profiles/reader-one/assets/" + asset
	f.request("GET", assetPath, "", nil, 404)
	foreign := baseSnapshot(1, 1)
	foreign.Profile.AvatarAssetID = asset
	f.request("PUT", "/api/publisher/snapshot", credential(5), foreign, 400)
	snap := baseSnapshot(1, 1)
	snap.Profile.AvatarAssetID = asset
	snap.Entries[0].CoverAssetID = asset
	receipt := decodeResponse[snapshotReceipt](t, f.request("PUT", "/api/publisher/snapshot", credential(1), snap, 200))
	if receipt.PublishedAt == "" {
		t.Fatal("missing confirmed public timestamp")
	}
	imageResponse := f.request("GET", assetPath, "", nil, 200)
	if bytes.Contains(imageResponse.Body.Bytes(), []byte("PRIVATE_IMAGE_METADATA")) || imageResponse.Header().Get("Content-Type") != "image/png" {
		t.Fatal("image was not stripped and normalized")
	}
	f.request("GET", "/api/public/profiles/other-owner/assets/"+asset, "", nil, 404)
	profile := decodeResponse[publicProfile](t, f.request("GET", "/api/public/profiles/reader-one", "", nil, 200))
	if profile.EntryCount != 2 || profile.FavoriteCount != 1 || profile.AvatarURL != assetPath {
		t.Fatalf("incorrect public profile: %+v", profile)
	}
	people := decodeResponse[profileList](t, f.request("GET", "/api/public/profiles?q="+url.QueryEscape("ÉTOILE"), "", nil, 200))
	if people.Total != 1 {
		t.Fatal("Unicode public identity search failed")
	}
	entries := decodeResponse[entryList](t, f.request("GET", "/api/public/profiles/reader-one/entries?q="+url.QueryEscape("ÉCLAT 100%")+"&type=book&status=completed&favorites=true", "", nil, 200))
	if entries.Total != 1 || len(entries.Entries) != 1 || !entries.Entries[0].Favorite || entries.Entries[0].Rating == nil {
		t.Fatalf("incorrect public filtered entries: %+v", entries)
	}
	empty := f.request("GET", "/api/public/profiles?q=nonexistent", "", nil, 200)
	if !strings.Contains(empty.Body.String(), `"profiles":[]`) {
		t.Fatal("empty profiles must be an array")
	}
	if got := decodeResponse[profileList](t, f.request("GET", "/api/public/profiles?q=%25", "", nil, 200)); got.Total != 0 {
		t.Fatal("LIKE wildcard was not escaped")
	}
	replay := decodeResponse[snapshotReceipt](t, f.request("PUT", "/api/publisher/snapshot", credential(1), snap, 200))
	if replay != receipt {
		t.Fatal("identical replay changed receipt")
	}
	conflict := baseSnapshot(1, 1)
	conflict.Profile.Bio = "Changed at same revision"
	f.request("PUT", "/api/publisher/snapshot", credential(1), conflict, 409)
	f.now = f.now.Add(time.Hour)
	snap.Revision = 2
	equal := decodeResponse[snapshotReceipt](t, f.request("PUT", "/api/publisher/snapshot", credential(1), snap, 200))
	if equal.Revision != 2 || equal.PublishedAt != receipt.PublishedAt {
		t.Fatal("equal content advanced public activity timestamp")
	}
	snap.Revision = 1
	f.request("PUT", "/api/publisher/snapshot", credential(1), snap, 409)
	snap.Generation, snap.Revision = 2, 3
	f.request("PUT", "/api/publisher/snapshot", credential(1), snap, 409)
	f.reopen()
	status := decodeResponse[publisherStatus](t, f.request("GET", "/api/publisher/status", credential(1), nil, 200))
	if status.Revision != 2 || status.PublishedAt != receipt.PublishedAt {
		t.Fatal("restart lost publication acknowledgement")
	}
	f.request("GET", assetPath, "", nil, 200)
	f.request("POST", "/api/publisher/profiles", "", req, 200)
	f.request("POST", "/api/publisher/profiles", "", createRequest{invite, "restart-owner", credential(9), credential(10)}, 400)
	var savedPublisher, savedRecovery string
	if err := f.store.db.QueryRow("SELECT publisher_hash,recovery_hash FROM profiles WHERE handle='reader-one'").Scan(&savedPublisher, &savedRecovery); err != nil {
		t.Fatal(err)
	}
	wantPub, _ := verifier(credential(1))
	wantRecovery, _ := verifier(credential(2))
	if savedPublisher != wantPub || savedRecovery != wantRecovery {
		t.Fatal("credentials must persist only SHA256 verifiers")
	}
	// A reduction removes old asset reachability immediately, even while staging is retained.
	reduced := baseSnapshot(1, 3)
	reduced.Options = shareOptions{}
	reduced.Entries = []snapshotEntry{{Key: "opaque_B", Title: "Beta", Type: "anime"}}
	reduced.FavoriteKeys = []string{}
	f.request("PUT", "/api/publisher/snapshot", credential(1), reduced, 200)
	f.request("GET", assetPath, "", nil, 404)
	f.request("GET", "/api/public/profiles/reader-one/entries?status=completed", "", nil, 400)
	f.request("GET", "/api/public/profiles/reader-one/entries?favorites=true", "", nil, 400)
	result := f.request("GET", "/api/public/profiles/reader-one/entries", "", nil, 200)
	if strings.Contains(result.Body.String(), `"status"`) || strings.Contains(result.Body.String(), `"rating"`) {
		t.Fatal("unshared personal fields leaked")
	}
}

func TestDeletionRecoveryAndOperatorTombstones(t *testing.T) {
	f := fixture(t)
	f.create("recover-me", 1, 2)
	f.request("PUT", "/api/publisher/snapshot", credential(1), baseSnapshot(1, 1), 200)
	removed := decodeResponse[removalReceipt](t, f.request("DELETE", "/api/publisher/profile", credential(1), nil, 200))
	if !removed.Removed || removed.Generation != 2 {
		t.Fatal("deletion receipt must identify invalidation generation")
	}
	f.request("GET", "/api/public/profiles/recover-me", "", nil, 404)
	f.request("PUT", "/api/publisher/snapshot", credential(1), baseSnapshot(1, 99), 401)
	f.reopen()
	if retry := decodeResponse[removalReceipt](t, f.request("DELETE", "/api/publisher/profile", credential(1), nil, 200)); retry != removed {
		t.Fatal("deletion receipt did not survive restart")
	}
	req := recoverRequest{"recover-me", credential(2), credential(3), credential(20)}
	recovered := decodeResponse[binding](t, f.request("POST", "/api/publisher/recover", "", req, 200))
	if recovered.Generation != 3 {
		t.Fatal("recovery did not rotate generation")
	}
	if retry := decodeResponse[binding](t, f.request("POST", "/api/publisher/recover", "", req, 200)); retry != recovered {
		t.Fatal("recovery retry rotated twice")
	}
	f.request("GET", "/api/public/profiles/recover-me", "", nil, 404)
	f.request("PUT", "/api/publisher/snapshot", credential(3), baseSnapshot(1, 5), 409)
	f.request("PUT", "/api/publisher/snapshot", credential(3), baseSnapshot(3, 1), 200)
	f.request("DELETE", "/api/publisher/profile", credential(1), nil, 200)
	f.request("GET", "/api/public/profiles/recover-me", "", nil, 200)
	f.request("POST", "/api/publisher/recover", "", recoverRequest{"recover-me", credential(20), credential(1), credential(21)}, 409)
	asset := decodeResponse[map[string]string](t, f.request("POST", "/api/publisher/assets", credential(3), pngFixture(t, 2, 2), 200))["assetId"]
	snap := baseSnapshot(3, 2)
	snap.Profile.AvatarAssetID = asset
	f.request("PUT", "/api/publisher/snapshot", credential(3), snap, 200)
	if err := f.store.moderate(context.Background(), "recover-me", "remove"); err != nil {
		t.Fatal(err)
	}
	f.request("POST", "/api/publisher/recover", "", recoverRequest{"recover-me", credential(20), credential(4), credential(21)}, 403)
	f.request("PUT", "/api/publisher/snapshot", credential(3), snap, 403)
	moderatedRemoval := decodeResponse[removalReceipt](t, f.request("DELETE", "/api/publisher/profile", credential(3), nil, 200))
	if !moderatedRemoval.Removed || moderatedRemoval.Generation != 4 {
		t.Fatal("moderation purge must confirm only its retired generation")
	}
	f.request("GET", "/api/public/profiles/recover-me/assets/"+asset, "", nil, 404)
	var assets, entries int
	if err := f.store.db.QueryRow("SELECT COUNT(*) FROM assets").Scan(&assets); err != nil {
		t.Fatal(err)
	}
	if err := f.store.db.QueryRow("SELECT COUNT(*) FROM entries").Scan(&entries); err != nil {
		t.Fatal(err)
	}
	if assets != 0 || entries != 0 {
		t.Fatal("moderation must purge projection and image blobs")
	}
	f.reopen()
	f.request("POST", "/api/publisher/recover", "", recoverRequest{"recover-me", credential(20), credential(4), credential(21)}, 403)
	if err := f.store.moderate(context.Background(), "recover-me", "restore"); err != nil {
		t.Fatal(err)
	}
	f.request("GET", "/api/public/profiles/recover-me", "", nil, 404)
	recovered = decodeResponse[binding](t, f.request("POST", "/api/publisher/recover", "", recoverRequest{"recover-me", credential(20), credential(4), credential(21)}, 200))
	f.request("PUT", "/api/publisher/snapshot", credential(4), baseSnapshot(recovered.Generation, 1), 200)
	if retry := decodeResponse[removalReceipt](t, f.request("DELETE", "/api/publisher/profile", credential(3), nil, 200)); retry != moderatedRemoval {
		t.Fatal("moderation removal receipt changed after recovery")
	}
	f.request("GET", "/api/public/profiles/recover-me", "", nil, 200)
	if err := f.store.moderate(context.Background(), "recover-me", "suspend"); err != nil {
		t.Fatal(err)
	}
	if err := f.store.moderate(context.Background(), "recover-me", "remove"); err != nil {
		t.Fatal(err)
	}
	f.request("POST", "/api/publisher/recover", "", recoverRequest{"recover-me", credential(21), credential(5), credential(22)}, 403)
	f.request("PUT", "/api/publisher/snapshot", credential(4), baseSnapshot(recovered.Generation, 2), 403)
	f.request("GET", "/api/public/profiles", "", nil, 200)
}

func TestSnapshotFailureRollsBackProjectionAndRevision(t *testing.T) {
	f := fixture(t)
	f.create("atomic-reader", 1, 2)
	first := baseSnapshot(1, 1)
	f.request("PUT", "/api/publisher/snapshot", credential(1), first, 200)
	if _, err := f.store.db.Exec(`CREATE TRIGGER reject_fixture BEFORE INSERT ON entries WHEN NEW.entry_key='reject' BEGIN SELECT RAISE(ABORT,'fixture rejection'); END`); err != nil {
		t.Fatal(err)
	}
	broken := baseSnapshot(1, 2)
	broken.Profile.DisplayName = "Must roll back"
	broken.Entries[1].Key = "reject"
	hash, _ := verifier(credential(1))
	if _, err := f.store.publish(context.Background(), hash, broken); err == nil {
		t.Fatal("expected transactional failure")
	}
	f.reopen()
	status, err := f.store.status(context.Background(), hash)
	if err != nil || status.Revision != 1 {
		t.Fatalf("failed snapshot advanced revision: %+v %v", status, err)
	}
	profile, err := f.store.profile(context.Background(), "atomic-reader")
	if err != nil || profile.DisplayName != first.Profile.DisplayName || profile.EntryCount != 2 {
		t.Fatalf("partial snapshot persisted: %+v %v", profile, err)
	}
	entries, err := f.store.entries(context.Background(), "atomic-reader", listQuery{Page: 1, PageSize: 24})
	if err != nil || entries.Total != 2 {
		t.Fatalf("old entries were not restored: %+v %v", entries, err)
	}
}

func TestRacingRecoveryAndSnapshotCannotResurrect(t *testing.T) {
	f := fixture(t)
	f.create("race-reader", 1, 2)
	hash, _ := verifier(credential(1))
	start := make(chan struct{})
	var wg sync.WaitGroup
	var recoverErr, publishErr error
	wg.Add(2)
	go func() {
		defer wg.Done()
		<-start
		_, publishErr = f.store.publish(context.Background(), hash, baseSnapshot(1, 99))
	}()
	go func() {
		defer wg.Done()
		<-start
		_, recoverErr = f.store.recover(context.Background(), recoverRequest{"race-reader", credential(2), credential(3), credential(20)})
	}()
	close(start)
	wg.Wait()
	if recoverErr != nil {
		t.Fatal(recoverErr)
	}
	if publishErr != nil {
		var expected *apiError
		if !errors.As(publishErr, &expected) || expected.Status != 401 {
			t.Fatal(publishErr)
		}
	}
	if _, err := f.store.profile(context.Background(), "race-reader"); err == nil {
		t.Fatal("old snapshot survived recovery")
	}
	if _, err := f.store.publish(context.Background(), hash, baseSnapshot(1, 100)); err == nil {
		t.Fatal("retired token resurrected projection")
	}
}
