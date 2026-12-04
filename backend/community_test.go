package main

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func communityTestStore(t *testing.T) *store {
	t.Helper()
	s, err := newStore(filepath.Join(t.TempDir(), "library.json"))
	if err != nil {
		t.Fatal(err)
	}
	s.items = []Media{{ID: 7, Title: "Public title", Type: "anime", Status: "completed", Rating: 8, Progress: 12, Total: 12, Notes: "PRIVATE_NOTE_SENTINEL", Provider: "anilist", ProviderID: "PRIVATE_PROVIDER_ID", ProviderURL: "https://private.example/account", CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC()}, {ID: 8, Title: "HIDDEN_TITLE_SENTINEL", Type: "book", Status: "planned", Notes: "HIDDEN_NOTE_SENTINEL"}}
	s.favoriteMediaIDs = []int{7, 8}
	s.nextID = 9
	s.normalizeLoadedState()
	if err := s.persistLocked(); err != nil {
		t.Fatal(err)
	}
	return s
}

func communityTestConfiguration() communityConfiguration {
	return communityConfiguration{Handle: "public-reader", DisplayName: "Public reader", Bio: "Public bio", Scope: "selected", SelectedMediaIDs: []int{7}}
}

func communityTestRequest(t *testing.T, p *communityPublisher, method, path string, input any) *httptest.ResponseRecorder {
	t.Helper()
	var body []byte
	if input != nil {
		var err error
		body, err = json.Marshal(input)
		if err != nil {
			t.Fatal(err)
		}
	}
	req := httptest.NewRequest(method, path, bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Honne-Public-Profile", "1")
	mux := http.NewServeMux()
	p.register(mux)
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, req)
	return response
}

func communityTestPreview(t *testing.T, p *communityPublisher, c communityConfiguration) string {
	t.Helper()
	response := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/preview", c)
	if response.Code != 200 {
		t.Fatalf("preview: %d %s", response.Code, response.Body.String())
	}
	var receipt struct {
		PreviewToken string `json:"previewToken"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &receipt); err != nil || receipt.PreviewToken == "" {
		t.Fatalf("preview receipt: %v", err)
	}
	return receipt.PreviewToken
}

func communityTestActivate(t *testing.T, p *communityPublisher, c communityConfiguration) {
	t.Helper()
	token := communityTestPreview(t, p, c)
	response := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/activate", map[string]string{"previewToken": token, "inviteCode": "synthetic-invitation"})
	if response.Code != 202 {
		t.Fatalf("activate: %d %s", response.Code, response.Body.String())
	}
	if strings.Contains(response.Body.String(), "publisherToken") || strings.Contains(response.Body.String(), "recoveryToken") {
		t.Fatal("activation exposed credentials")
	}
}

func TestCommunityPreviewRequiresCurrentProjectionAndExplicitConsent(t *testing.T) {
	s := communityTestStore(t)
	p := newCommunityPublisher(config{PublicHubURL: "https://hub.example"}, s)
	c := communityTestConfiguration()
	response := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/preview", c)
	if response.Code != 200 || s.community != nil {
		t.Fatal("preview mutated durable publication state")
	}
	for _, secret := range []string{"PRIVATE_NOTE_SENTINEL", "HIDDEN_TITLE_SENTINEL", "PRIVATE_PROVIDER_ID", "progress", "createdAt", "updatedAt"} {
		if strings.Contains(response.Body.String(), secret) {
			t.Fatalf("preview leaked %s", secret)
		}
	}
	var preview struct {
		PreviewToken string           `json:"previewToken"`
		Entries      []map[string]any `json:"entries"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &preview); err != nil {
		t.Fatal(err)
	}
	if len(preview.Entries) != 1 || preview.Entries[0]["status"] != nil || preview.Entries[0]["rating"] != nil || preview.Entries[0]["key"] == "7" {
		t.Fatal("preview disclosed unapproved fields/local identity")
	}
	s.mu.Lock()
	s.items[0].Title = "Changed public title"
	err := s.persistLocked()
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	response = communityTestRequest(t, p, http.MethodPost, "/api/public-profile/activate", map[string]string{"previewToken": preview.PreviewToken, "inviteCode": "invite"})
	if response.Code != 409 || s.community != nil {
		t.Fatal("stale preview activated publication")
	}
	token := communityTestPreview(t, p, c)
	p.mu.Lock()
	receipt := p.receipts[token]
	receipt.Expires = time.Now().Add(-time.Minute)
	p.receipts[token] = receipt
	p.mu.Unlock()
	response = communityTestRequest(t, p, http.MethodPost, "/api/public-profile/activate", map[string]string{"previewToken": token, "inviteCode": "invite"})
	if response.Code != 409 {
		t.Fatal("expired receipt was accepted")
	}
}

func TestCommunityMutationBoundaryAndHubConfiguration(t *testing.T) {
	s := communityTestStore(t)
	p := newCommunityPublisher(config{PublicHubURL: "https://hub.example", AllowedOrigin: "https://private.example"}, s)
	for _, headers := range []map[string]string{{}, {"X-Honne-Public-Profile": "1", "Origin": "https://attacker.example"}, {"X-Honne-Public-Profile": "1", "Origin": "https://private.example", "Sec-Fetch-Site": "cross-site"}} {
		req := httptest.NewRequest(http.MethodPost, "/api/public-profile/preview", strings.NewReader(`{}`))
		for key, value := range headers {
			req.Header.Set(key, value)
		}
		req.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		p.previewHandler(response, req)
		if response.Code != 403 {
			t.Fatalf("unsafe mutation accepted: %v", headers)
		}
	}
	unknown := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/preview", map[string]any{"hubUrl": "https://attacker.example"})
	if unknown.Code != 400 {
		t.Fatal("frontend-controlled hub URL was accepted")
	}
	for _, raw := range []string{"http://hub.example", "https://user:password@hub.example", "https://hub.example/path", "https://hub.example?secret=x", "https://hub.example#secret", "javascript:alert(1)"} {
		if _, err := validateCommunityHubURL(raw, false); err == nil {
			t.Fatalf("unsafe hub URL accepted: %s", raw)
		}
	}
	if got, err := validateCommunityHubURL("http://127.0.0.1:8080/", true); err != nil || got != "http://127.0.0.1:8080" {
		t.Fatalf("explicit local HTTP rejected: %s %v", got, err)
	}
	status := communityTestRequest(t, newCommunityPublisher(config{}, s), http.MethodGet, "/api/public-profile", nil)
	if status.Code != 200 || !strings.Contains(status.Body.String(), `"available":false`) || !strings.Contains(status.Body.String(), `"selectedMediaIds":[]`) {
		t.Fatal("disabled community broke private status")
	}
}

func TestCommunityCoalescingIgnoresPrivateMutationsAndRollsBack(t *testing.T) {
	s := communityTestStore(t)
	p := newCommunityPublisher(config{PublicHubURL: "https://hub.example"}, s)
	communityTestActivate(t, p, communityTestConfiguration())
	s.mu.Lock()
	initial := cloneCommunity(s.community)
	s.items[0].Notes = "private note changed"
	s.items[0].Progress--
	s.items[0].Rating = 9
	s.items[0].UpdatedAt = time.Now().UTC()
	s.items[1].Title = "hidden title changed"
	s.favoriteMediaIDs = []int{8}
	s.items = append(s.items, Media{ID: 9, Title: "Future private title", Type: "game", Status: "planned"})
	s.nextID = 10
	if err := s.persistLocked(); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(initial, s.community) {
		t.Fatal("private-only change created publication work")
	}
	s.items[0].Title = "Relevant change"
	if err := s.persistLocked(); err != nil {
		t.Fatal(err)
	}
	if s.community.Revision != initial.Revision+1 || s.community.Epoch != initial.Epoch+1 {
		t.Fatal("public change did not coalesce atomically")
	}
	before := cloneCommunity(s.community)
	oldPath := s.path
	blocker := filepath.Join(t.TempDir(), "not-directory")
	if err := os.WriteFile(blocker, []byte("blocked"), 0600); err != nil {
		t.Fatal(err)
	}
	s.path = filepath.Join(blocker, "library.json")
	s.items[0].Title = "Unpersistable change"
	if err := s.persistLocked(); err == nil {
		t.Fatal("expected persistence failure")
	}
	if !reflect.DeepEqual(before, s.community) {
		t.Fatal("outbox changed after persistence failure")
	}
	s.items[0].Title = "Relevant change"
	s.path = oldPath
	s.mu.Unlock()
	reopened, err := newStore(s.path)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(reopened.community, before) {
		t.Fatal("restart lost durable coalesced work")
	}
}

func TestCommunityCredentialsPersistBeforeRemoteCreateAndLostResponseReplays(t *testing.T) {
	s := communityTestStore(t)
	var requests []map[string]string
	var snapshots [][]byte
	var mu sync.Mutex
	hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/publisher/profiles":
			var input map[string]string
			if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
				t.Error(err)
			}
			reopened, err := newStore(s.path)
			if err != nil || reopened.community == nil || reopened.community.PublisherToken != input["publisherToken"] || reopened.community.RecoveryToken != input["recoveryToken"] {
				t.Error("credentials not durable before remote creation")
			}
			mu.Lock()
			requests = append(requests, input)
			count := len(requests)
			mu.Unlock()
			if count == 1 {
				_, _ = io.WriteString(w, "response lost")
				return
			}
			writeJSON(w, 201, communityBinding{ProfileID: 42, Handle: "public-reader", Generation: 1, PublicURL: "http://community.example/u/public-reader"})
		case "/api/publisher/snapshot":
			data, _ := io.ReadAll(r.Body)
			mu.Lock()
			snapshots = append(snapshots, data)
			count := len(snapshots)
			mu.Unlock()
			if count == 1 {
				_, _ = io.WriteString(w, "response lost")
				return
			}
			var snapshot communitySnapshot
			_ = json.Unmarshal(data, &snapshot)
			writeJSON(w, 200, map[string]any{"revision": snapshot.Revision, "publishedAt": "2026-11-13T12:00:00Z"})
		default:
			t.Errorf("unexpected hub request %s", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer hub.Close()
	p := newCommunityPublisher(config{PublicHubURL: hub.URL, PublicHubAllowHTTP: true}, s)
	communityTestActivate(t, p, communityTestConfiguration())
	p.processOnce(context.Background())
	if s.community.State != "failed" || s.community.Action != "create" {
		t.Fatal("lost creation response was falsely acknowledged")
	}
	if response := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/retry", map[string]string{}); response.Code != 200 {
		t.Fatal(response.Body.String())
	}
	p.processOnce(context.Background())
	if len(requests) != 2 || !reflect.DeepEqual(requests[0], requests[1]) {
		t.Fatal("uncertain creation changed durable credentials")
	}
	p.processOnce(context.Background())
	if s.community.State != "failed" || len(s.community.Prepared) == 0 {
		t.Fatal("lost snapshot response lost its durable replay bytes")
	}
	reopened, err := newStore(s.path)
	if err != nil {
		t.Fatal(err)
	}
	p = newCommunityPublisher(p.cfg, reopened)
	if response := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/retry", map[string]string{}); response.Code != 200 {
		t.Fatal(response.Body.String())
	}
	p.processOnce(context.Background())
	if reopened.community.State != "published" || len(snapshots) != 2 || !bytes.Equal(snapshots[0], snapshots[1]) {
		t.Fatal("restart did not idempotently replay exact prepared snapshot")
	}
	for _, secret := range []string{"PRIVATE_NOTE_SENTINEL", "HIDDEN_TITLE_SENTINEL", "PRIVATE_PROVIDER_ID", "providerUrl", "progress", "createdAt", "updatedAt", requests[0]["publisherToken"], requests[0]["recoveryToken"]} {
		if bytes.Contains(snapshots[0], []byte(secret)) {
			t.Fatalf("wire leaked %s", secret)
		}
	}
	backup, err := reopened.backupSnapshot()
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{requests[0]["publisherToken"], requests[0]["recoveryToken"], "synthetic-invitation", `"prepared"`, `"action"`, `"assetIds"`} {
		if bytes.Contains(backup, []byte(secret)) {
			t.Fatal("portable backup exposed credentials or replay authority")
		}
	}
	var portable persistedStore
	if err := json.Unmarshal(backup, &portable); err != nil || portable.Community.KeySalt != reopened.community.KeySalt {
		t.Fatal("portable backup lost non-authorizing public identity mappings")
	}
	status := communityTestRequest(t, p, http.MethodGet, "/api/public-profile", nil)
	if strings.Contains(status.Body.String(), requests[0]["recoveryToken"]) {
		t.Fatal("normal GET exposed recovery credential")
	}
	download := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/recovery-key", map[string]string{})
	if download.Code != 200 || strings.TrimSpace(download.Body.String()) != requests[0]["recoveryToken"] || download.Header().Get("Content-Disposition") == "" {
		t.Fatal("explicit recovery download failed")
	}
}

func TestCommunitySharingOptionsAndFutureSelection(t *testing.T) {
	s := communityTestStore(t)
	c := communityTestConfiguration()
	salt := strings.Repeat("a", 64)
	first, _, err := communityProjection(c, salt, s.items, s.favoriteMediaIDs)
	if err != nil {
		t.Fatal(err)
	}
	c.ShareStatus = true
	c.ShareRating = true
	c.ShareFavorites = true
	shared, _, err := communityProjection(c, salt, s.items, s.favoriteMediaIDs)
	if err != nil {
		t.Fatal(err)
	}
	if shared.Entries[0].Key != first.Entries[0].Key || shared.Entries[0].Status != "completed" || shared.Entries[0].Rating != 8 || len(shared.FavoriteKeys) != 1 {
		t.Fatal("separate public options or stable profile keys failed")
	}
	s.items = append(s.items, Media{ID: 9, Title: "Future", Type: "game"})
	selected, _, _ := communityProjection(c, salt, s.items, s.favoriteMediaIDs)
	if len(selected.Entries) != 1 {
		t.Fatal("selected scope exposed a future item")
	}
	c.Scope = "all"
	all, _, _ := communityProjection(c, salt, s.items, s.favoriteMediaIDs)
	if len(all.Entries) != 3 || len(all.FavoriteKeys) != 2 {
		t.Fatal("all scope did not include current and future items")
	}
	other, _, _ := communityProjection(c, strings.Repeat("b", 64), s.items, s.favoriteMediaIDs)
	if other.Entries[0].Key == all.Entries[0].Key {
		t.Fatal("public keys correlate local IDs across profiles")
	}
}

func TestCommunityPublicArtworkNeverFetchesManualOrUnsupportedProviders(t *testing.T) {
	for _, item := range []Media{{CoverURL: "https://s4.anilist.co/file/example.jpg"}, {Provider: "rawg", ProviderID: "1", CoverURL: "https://media.rawg.io/media/example.jpg"}, {Provider: "open_library", ProviderID: "1", CoverURL: "https://covers.openlibrary.org/b/id/1.jpg"}, {Provider: "anilist", ProviderID: "1", CoverURL: "https://s4.anilist.co@localhost/private.jpg"}, {Provider: "anilist", ProviderID: "1", CoverURL: "http://127.0.0.1/cover.jpg"}, {Provider: "anilist", ProviderID: "1", CoverURL: "https://s4.anilist.co/file/x.jpg?token=private"}} {
		if communityPreviewCoverURL(item) != "" {
			t.Fatal("manual, unsupported or unsafe artwork was a publication candidate")
		}
	}
	item := Media{Provider: "anilist", ProviderID: "1", CoverURL: "https://s4.anilist.co/file/example.jpg"}
	if communityPreviewCoverURL(item) != item.CoverURL {
		t.Fatal("permitted known provider cover was discarded")
	}
}

func TestCommunityExistingCRUDAndFavoritesShareOneDurableOutbox(t *testing.T) {
	s := communityTestStore(t)
	p := newCommunityPublisher(config{PublicHubURL: "https://hub.example"}, s)
	c := communityTestConfiguration()
	c.ShareFavorites = true
	communityTestActivate(t, p, c)
	a := &app{store: s}
	initial := s.community.Revision
	if err := s.replaceFavorites([]int{7}); err != nil {
		t.Fatal(err)
	}
	if s.community.Revision != initial {
		t.Fatal("removing hidden favorite enqueued a public change")
	}
	if err := s.replaceFavorites([]int{8}); err != nil {
		t.Fatal(err)
	}
	if s.community.Revision != initial+1 {
		t.Fatal("visible favorite removal did not enqueue")
	}
	body, _ := json.Marshal(mediaInput{Title: "New selected-scope private title", Type: "anime", Status: "planned"})
	response := httptest.NewRecorder()
	a.createMedia(response, httptest.NewRequest(http.MethodPost, "/api/media", bytes.NewReader(body)))
	if response.Code != 201 || s.community.Revision != initial+1 {
		t.Fatal("existing create path exposed selected-scope future entry")
	}
	body, _ = json.Marshal(mediaInput{Title: "Public title edited", Type: "anime", Status: "completed", Provider: "anilist", ProviderID: "PRIVATE_PROVIDER_ID", Notes: "private"})
	request := httptest.NewRequest(http.MethodPatch, "/api/media/7", bytes.NewReader(body))
	request.SetPathValue("id", "7")
	response = httptest.NewRecorder()
	a.updateMedia(response, request)
	if response.Code != 200 || s.community.Revision != initial+2 {
		t.Fatal("existing update path did not atomically queue public change")
	}
	request = httptest.NewRequest(http.MethodDelete, "/api/media/7", nil)
	request.SetPathValue("id", "7")
	response = httptest.NewRecorder()
	a.deleteMedia(response, request)
	if response.Code != 204 || s.community.Revision != initial+3 || len(s.community.Configuration.SelectedMediaIDs) != 0 {
		t.Fatal("existing delete path left publication selection or failed to queue")
	}
	reopened, err := newStore(s.path)
	if err != nil {
		t.Fatal(err)
	}
	if reopened.community.Revision != s.community.Revision || len(reopened.community.Configuration.SelectedMediaIDs) != 0 || len(reopened.items) != 2 {
		t.Fatal("CRUD/public outbox was not durable as one snapshot")
	}
}

func communityTestImage(t *testing.T) []byte {
	t.Helper()
	var data bytes.Buffer
	if err := png.Encode(&data, image.NewRGBA(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatal(err)
	}
	return data.Bytes()
}

func TestCommunityAvatarRequiresExplicitUploadAndQuotaUsesRealFallback(t *testing.T) {
	s := communityTestStore(t)
	s.appearance.AvatarContentType = "image/png"
	s.appearance.AvatarData = communityTestImage(t)
	var snapshots atomic.Int32
	hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/publisher/assets":
			writeJSON(w, 422, map[string]string{"error": "asset quota reached"})
		case "/api/publisher/snapshot":
			var snapshot communitySnapshot
			if err := json.NewDecoder(r.Body).Decode(&snapshot); err != nil {
				t.Error(err)
			}
			if snapshot.Profile.AvatarAssetID != "" || len(snapshot.Entries) != 1 {
				t.Error("quota fallback changed collection or advertised missing avatar")
			}
			snapshots.Add(1)
			writeJSON(w, 200, map[string]any{"revision": snapshot.Revision, "publishedAt": "2026-11-13T12:00:00Z"})
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
		}
	}))
	defer hub.Close()
	p := newCommunityPublisher(config{PublicHubURL: hub.URL, PublicHubAllowHTTP: true}, s)
	if response := communityTestRequest(t, p, http.MethodGet, "/api/public-profile/avatar", nil); response.Code != 404 {
		t.Fatal("private avatar was silently reused publicly")
	}
	req := httptest.NewRequest(http.MethodPut, "/api/public-profile/avatar", bytes.NewReader(communityTestImage(t)))
	req.Header.Set("Content-Type", "image/png")
	req.Header.Set("X-Honne-Public-Profile", "1")
	response := httptest.NewRecorder()
	p.updateAvatarHandler(response, req)
	if response.Code != 200 || s.community.Armed || s.community.State != "disabled" {
		t.Fatal("explicit draft avatar upload activated publication or failed")
	}
	p = communityTestBoundState(t, s, hub.URL)
	p.processOnce(context.Background())
	if s.community.State != "published" || snapshots.Load() != 1 {
		t.Fatal("asset quota prevented useful title/privacy publication")
	}
}

func TestCommunityPortableRestorePreservesEntryMappingsWithoutPublicationAuthority(t *testing.T) {
	source := communityTestStore(t)
	sourcePublisher := newCommunityPublisher(config{PublicHubURL: "https://hub.example"}, source)
	configuration := communityTestConfiguration()
	communityTestActivate(t, sourcePublisher, configuration)
	originalKey := communityEntryKey(source.community.KeySalt, 7)
	data, err := source.backupSnapshot()
	if err != nil {
		t.Fatal(err)
	}
	destination, err := newStore(filepath.Join(t.TempDir(), "restored.json"))
	if err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodPost, "/api/backup/restore", bytes.NewReader(data))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set(restoreConfirmationHeader, "replace")
	response := httptest.NewRecorder()
	(&app{store: destination}).restoreBackup(response, request)
	if response.Code != 200 || destination.community.Armed || destination.community.Action != "" || destination.community.PublisherToken != "" || destination.community.RecoveryToken != "" {
		t.Fatal("portable restore acquired publication authority")
	}
	p := newCommunityPublisher(config{PublicHubURL: "https://hub.example"}, destination)
	preview := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/preview", configuration)
	var same struct {
		Entries []communityPreviewEntry `json:"entries"`
	}
	if err := json.Unmarshal(preview.Body.Bytes(), &same); err != nil || len(same.Entries) != 1 || same.Entries[0].Key != originalKey {
		t.Fatal("same-profile recovery preview lost backed-up entry identity")
	}
	configuration.Handle = "genuinely-different"
	preview = communityTestRequest(t, p, http.MethodPost, "/api/public-profile/preview", configuration)
	var different struct {
		Entries []communityPreviewEntry `json:"entries"`
	}
	if err := json.Unmarshal(preview.Body.Bytes(), &different); err != nil || len(different.Entries) != 1 || different.Entries[0].Key == originalKey {
		t.Fatal("different handle reused profile-scoped entry mappings")
	}
}
