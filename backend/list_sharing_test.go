package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"
)

type sharingHubFixture struct {
	mu                sync.Mutex
	server            *httptest.Server
	registered        [][]byte
	recovered         [][]byte
	published         []listSharedSnapshot
	lostRegister      bool
	lostRecovery      bool
	badPublicationAck bool
}

func sharingFixture(t *testing.T) (*store, *listSharingPublisher, *sharingHubFixture) {
	t.Helper()
	s := validationSQLiteStore(t)
	s.mu.Lock()
	s.items = []Media{{ID: 1, Title: "Only book", Type: "book", Status: "in_progress", Progress: 25, Total: 100, Rating: 8, Notes: "never disclose this note", CoverURL: "https://private.example/image", Provider: "manual"}, {ID: 2, Title: "Only movie", Type: "movie", Status: "completed", Rating: 9, Notes: "another private note"}, {ID: 3, Title: "Never shared", Type: "anime", Status: "planned"}}
	s.nextID = 4
	for i := range s.items {
		s.items[i].PlayedOnPlatforms = []string{}
		s.items[i].CatalogPlatforms = []string{}
	}
	s.personalLists = []personalList{{ID: 7, Name: "Shared selection", Description: "Explicit list description", MediaIDs: []int{2, 1}}}
	s.nextListID = 8
	if err := s.persistLocked(); err != nil {
		t.Fatal(err)
	}
	s.mu.Unlock()
	hub := &sharingHubFixture{}
	hub.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hub.mu.Lock()
		defer hub.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		data, _ := io.ReadAll(r.Body)
		switch {
		case r.URL.Path == "/api/list-publisher/register":
			hub.registered = append(hub.registered, data)
			if hub.lostRegister {
				hub.lostRegister = false
				w.WriteHeader(503)
				_, _ = io.WriteString(w, `{"code":"unavailable"}`)
				return
			}
			_ = json.NewEncoder(w).Encode(listSharingBinding{41, 1, hub.server.URL})
		case r.URL.Path == "/api/list-publisher/recover":
			hub.recovered = append(hub.recovered, data)
			if hub.lostRecovery {
				hub.lostRecovery = false
				w.WriteHeader(503)
				_, _ = io.WriteString(w, `{"code":"unavailable"}`)
				return
			}
			_ = json.NewEncoder(w).Encode(listSharingBinding{41, 2, hub.server.URL})
		case r.URL.Path == "/api/list-publisher/status":
			generation := int64(1)
			if len(hub.recovered) > 0 {
				generation = 2
			}
			_ = json.NewEncoder(w).Encode(listSharingBinding{41, generation, hub.server.URL})
		case strings.HasPrefix(r.URL.Path, "/api/list-publisher/lists/"):
			var snapshot listSharedSnapshot
			if json.Unmarshal(data, &snapshot) != nil {
				t.Error("invalid publication JSON")
			}
			hub.published = append(hub.published, snapshot)
			revision := snapshot.Revision
			if hub.badPublicationAck {
				revision++
			}
			slug := strings.TrimPrefix(r.URL.Path, "/api/list-publisher/lists/")
			digest, err := listSnapshotDigest(data)
			if err != nil {
				t.Error(err)
			}
			_ = json.NewEncoder(w).Encode(listSharingAck{slug, snapshot.Generation, revision, snapshot.Active, digest, time.Now().UTC().Format(time.RFC3339Nano), hub.server.URL + "/l/" + slug})
		default:
			t.Errorf("unexpected profile/provider request: %s", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	t.Cleanup(hub.server.Close)
	p := newListSharingPublisher(newCommunityPublisher(config{PublicHubURL: hub.server.URL, PublicHubAllowHTTP: true}, s))
	return s, p, hub
}

func sharingRequest(t *testing.T, p *listSharingPublisher, method, path string, body any, want int) *httptest.ResponseRecorder {
	t.Helper()
	var data []byte
	if body != nil {
		var err error
		data, err = json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
	}
	r := httptest.NewRequest(method, path, bytes.NewReader(data))
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("X-Honne-List-Sharing", "1")
	w := httptest.NewRecorder()
	mux := http.NewServeMux()
	p.register(mux)
	mux.ServeHTTP(w, r)
	if w.Code != want {
		t.Fatalf("%s %s returned %d, want %d: %s", method, path, w.Code, want, w.Body.String())
	}
	if w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("sensitive sharing response is cacheable")
	}
	return w
}

func previewList(t *testing.T, p *listSharingPublisher, policy listSharePolicy) string {
	t.Helper()
	w := sharingRequest(t, p, "POST", "/api/lists/7/sharing/preview", policy, 200)
	var result struct {
		PreviewToken string `json:"previewToken"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	return result.PreviewToken
}

func activateList(t *testing.T, p *listSharingPublisher, policy listSharePolicy, renew bool) {
	t.Helper()
	token := previewList(t, p, policy)
	sharingRequest(t, p, "POST", "/api/lists/7/sharing", map[string]any{"previewToken": token, "inviteCode": strings.Repeat("1", 64), "renewLink": renew}, 202)
}

func retryNow(s *store) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.listSharing.NextAttempt = time.Time{}
	for i := range s.listSharing.Shares {
		s.listSharing.Shares[i].NextAttempt = time.Time{}
	}
}

func TestSharingPreviewBoundsMetadataBeforeConsent(t *testing.T) {
	s, p, hub := sharingFixture(t)
	s.mu.Lock()
	s.items[0].Title = strings.Repeat("本", 201)
	if err := s.persistLocked(); err != nil {
		t.Fatal(err)
	}
	s.mu.Unlock()
	w := sharingRequest(t, p, "POST", "/api/lists/7/sharing/preview", listSharePolicy{}, 200)
	var preview struct {
		Entries []listSharedPreviewEntry `json:"entries"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &preview); err != nil {
		t.Fatal(err)
	}
	if utf8.RuneCountInString(preview.Entries[1].Title) != 200 {
		t.Fatal("preview did not apply the public title bound")
	}
	activateList(t, p, listSharePolicy{}, false)
	p.processOnce(context.Background())
	p.processOnce(context.Background())
	if hub.published[0].Entries[1].Title != preview.Entries[1].Title {
		t.Fatal("publication differs from preview")
	}
}

func TestSharingRejectsExhaustedCountersAndCorruptDurableWork(t *testing.T) {
	s, p, _ := sharingFixture(t)
	activateList(t, p, listSharePolicy{}, false)
	p.processOnce(context.Background())
	p.processOnce(context.Background())
	s.mu.Lock()
	s.listSharing.Epoch = math.MaxInt64 - 1
	if err := s.persistLocked(); err != nil {
		t.Fatal(err)
	}
	s.mu.Unlock()
	before, err := s.backupSnapshot()
	if err != nil {
		t.Fatal(err)
	}
	token := previewList(t, p, listSharePolicy{})
	sharingRequest(t, p, "POST", "/api/lists/7/sharing", map[string]any{"previewToken": token}, 409)
	sharingRequest(t, p, "DELETE", "/api/lists/7/sharing", nil, 409)
	sharingRequest(t, p, "POST", "/api/list-sharing/recover", map[string]any{"publisherId": 41, "recoveryKey": s.listSharing.RecoveryToken}, 409)
	after, err := s.backupSnapshot()
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("rejected counters mutated state")
	}
	for _, mutate := range []func(*listSharingState){
		func(c *listSharingState) { c.HubURL = "javascript:bad" },
		func(c *listSharingState) { c.Origin = "https://hub.example/#secret" },
		func(c *listSharingState) {
			c.Shares[0].ConfirmedURL = "https://other.example/l/" + c.Shares[0].Slug + "#" + c.Shares[0].ReadToken
		},
		func(c *listSharingState) { c.Shares[0].Prepared = []byte(`{"schemaVersion":999}`) },
	} {
		c := cloneListSharing(s.listSharing)
		mutate(c)
		if err := validateListSharing(persistedStore{Version: 14, ListSharing: c}); err == nil {
			t.Fatal("corrupt sharing state accepted")
		}
	}
}

func TestPrivateListSharingConsentProjectionUpdatesAndDeletion(t *testing.T) {
	s, p, hub := sharingFixture(t)
	preview := sharingRequest(t, p, "POST", "/api/lists/7/sharing/preview", listSharePolicy{}, 200)
	for _, forbidden := range []string{"never disclose", "progress", "never shared", "private.example", "recoveryToken", "publisherToken"} {
		if strings.Contains(strings.ToLower(preview.Body.String()), strings.ToLower(forbidden)) {
			t.Fatalf("private preview disclosed %s", forbidden)
		}
	}
	activateList(t, p, listSharePolicy{}, false)
	if s.community != nil {
		t.Fatal("public profile implicitly activated")
	}
	p.processOnce(context.Background())
	p.processOnce(context.Background())
	if len(hub.published) != 1 || hub.published[0].Entries[0].Title != "Only movie" || hub.published[0].Entries[1].Title != "Only book" {
		t.Fatal("selected membership/order changed")
	}
	for _, entry := range hub.published[0].Entries {
		if entry.Status != "" || entry.Rating != 0 {
			t.Fatal("optional fields published without consent")
		}
	}
	status := sharingRequest(t, p, "GET", "/api/list-sharing", nil, 200)
	if strings.Contains(status.Body.String(), s.listSharing.PublisherToken) || strings.Contains(status.Body.String(), s.listSharing.RecoveryToken) {
		t.Fatal("publisher credential leaked")
	}
	if s.listSharing.Shares[0].State != "published" || !strings.Contains(s.listSharing.Shares[0].ConfirmedURL, "#") {
		t.Fatal("confirmed fragment link missing")
	}
	before := s.listSharing.Shares[0].Revision
	s.mu.Lock()
	s.items[0].Notes = "private-only update"
	s.items[0].Progress++
	s.items[0].Rating = 7
	if err := s.persistLocked(); err != nil {
		t.Fatal(err)
	}
	s.mu.Unlock()
	if s.listSharing.Shares[0].Revision != before || s.listSharing.Shares[0].Action != "" {
		t.Fatal("private-only change enqueued publication")
	}
	if _, err := s.savePersonalList(7, personalListInput{Name: "Renamed", MediaIDs: []int{1, 2}}); err != nil {
		t.Fatal(err)
	}
	p.processOnce(context.Background())
	if len(hub.published) != 2 || hub.published[1].Entries[0].Title != "Only book" {
		t.Fatal("list update not propagated in order")
	}
	activateList(t, p, listSharePolicy{true, true}, false)
	p.processOnce(context.Background())
	if hub.published[2].Entries[0].Status != "in_progress" || hub.published[2].Entries[0].Rating != 7 {
		t.Fatal("opt-in fields missing")
	}
	if err := s.deletePersonalList(7); err != nil {
		t.Fatal(err)
	}
	p.processOnce(context.Background())
	last := hub.published[len(hub.published)-1]
	if last.Active || last.Name != "" || len(last.Entries) != 0 || s.listSharing.Shares[0].State != "removed" {
		t.Fatal("list deletion did not revoke public copy")
	}
}

func TestSharingPreviewRejectsChangedMembershipAndOrigin(t *testing.T) {
	s, p, _ := sharingFixture(t)
	token := previewList(t, p, listSharePolicy{})
	if _, err := s.savePersonalList(7, personalListInput{Name: "Changed", MediaIDs: []int{1}}); err != nil {
		t.Fatal(err)
	}
	sharingRequest(t, p, "POST", "/api/lists/7/sharing", map[string]any{"previewToken": token, "inviteCode": strings.Repeat("1", 64)}, 409)
	if s.listSharing != nil {
		t.Fatal("stale preview established publication authority")
	}
	r := httptest.NewRequest("POST", "/api/lists/7/sharing/preview", strings.NewReader(`{"shareStatus":false,"shareRating":false}`))
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("X-Honne-List-Sharing", "1")
	r.Header.Set("Origin", "https://attacker.example")
	w := httptest.NewRecorder()
	mux := http.NewServeMux()
	p.register(mux)
	mux.ServeHTTP(w, r)
	if w.Code != 403 {
		t.Fatal("cross-origin sharing was accepted")
	}
}

func TestSharingFailedRemovalCanRetryAfterPrivateListDeletion(t *testing.T) {
	s, p, hub := sharingFixture(t)
	activateList(t, p, listSharePolicy{}, false)
	p.processOnce(context.Background())
	p.processOnce(context.Background())
	if err := s.deletePersonalList(7); err != nil {
		t.Fatal(err)
	}
	hub.badPublicationAck = true
	p.processOnce(context.Background())
	if s.listSharing.Shares[0].State != "failed" || s.listSharing.Shares[0].Action != "remove" {
		t.Fatal("unconfirmed deletion was not retained")
	}
	sharingRequest(t, p, "POST", "/api/lists/7/sharing/retry", nil, 202)
	hub.badPublicationAck = false
	p.processOnce(context.Background())
	if s.listSharing.Shares[0].State != "removed" || s.listSharing.Shares[0].ConfirmedURL != "" {
		t.Fatal("deleted-list removal could not be reconciled")
	}
}

func TestSharingLostRegistrationAckAndRestartKeepSameAuthority(t *testing.T) {
	s, p, hub := sharingFixture(t)
	activateList(t, p, listSharePolicy{}, false)
	original := cloneListSharing(s.listSharing)
	hub.lostRegister = true
	p.processOnce(context.Background())
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := newSQLiteStore(s.path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	p = newListSharingPublisher(newCommunityPublisher(p.transport.cfg, reopened))
	retryNow(reopened)
	p.processOnce(context.Background())
	p.processOnce(context.Background())
	if len(hub.registered) != 2 || !bytes.Equal(hub.registered[0], hub.registered[1]) {
		t.Fatal("uncertain registration tuple changed")
	}
	if reopened.listSharing.PublisherToken != original.PublisherToken || reopened.listSharing.RecoveryToken != original.RecoveryToken || reopened.listSharing.Shares[0].State != "published" {
		t.Fatal("durable ownership or pending work lost")
	}
}

func TestSharingPersistFailuresAndInvalidAcknowledgementsNeverConfirm(t *testing.T) {
	s, p, hub := sharingFixture(t)
	if _, err := s.db.Exec("CREATE TRIGGER reject_sharing BEFORE INSERT ON list_sharing_publication BEGIN SELECT RAISE(ABORT,'synthetic failure'); END"); err != nil {
		t.Fatal(err)
	}
	sharingRequest(t, p, "POST", "/api/lists/7/sharing", map[string]any{"previewToken": previewList(t, p, listSharePolicy{}), "inviteCode": strings.Repeat("1", 64)}, 500)
	if s.listSharing != nil || len(hub.registered) > 0 {
		t.Fatal("failed confirmation changed state or called hub")
	}
	if _, err := s.db.Exec("DROP TRIGGER reject_sharing"); err != nil {
		t.Fatal(err)
	}
	activateList(t, p, listSharePolicy{}, false)
	p.processOnce(context.Background())
	hub.badPublicationAck = true
	p.processOnce(context.Background())
	if s.listSharing.Shares[0].ConfirmedURL != "" || s.listSharing.Shares[0].State != "failed" {
		t.Fatal("invalid acknowledgement advertised a working link")
	}
	frozen := slices.Clone(s.listSharing.Shares[0].Prepared)
	hub.badPublicationAck = false
	retryNow(s)
	p.processOnce(context.Background())
	encoded, _ := json.Marshal(hub.published[len(hub.published)-1])
	if !bytes.Equal(encoded, frozen) {
		t.Fatal("uncertain snapshot changed across retry")
	}
	if s.listSharing.Shares[0].State != "published" {
		t.Fatal("valid retry not confirmed")
	}
}

func TestSharingPortableBackupRecoveryAndUncertainRecovery(t *testing.T) {
	s, p, hub := sharingFixture(t)
	activateList(t, p, listSharePolicy{}, false)
	p.processOnce(context.Background())
	p.processOnce(context.Background())
	before := cloneListSharing(s.listSharing)
	backup, err := s.backupSnapshot()
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{before.PublisherToken, before.RecoveryToken, before.Shares[0].ReadToken, before.Shares[0].ConfirmedURL} {
		if strings.Contains(string(backup), secret) {
			t.Fatal("portable backup retained sharing authority")
		}
	}
	var portable persistedStore
	if err = json.Unmarshal(backup, &portable); err != nil {
		t.Fatal(err)
	}
	if portable.ListSharing.Armed || portable.ListSharing.State != "paused" || portable.ListSharing.Shares[0].Active {
		t.Fatal("portable backup can silently republish")
	}
	key := sharingRequest(t, p, "POST", "/api/list-sharing/recovery-key", nil, 200)
	if !strings.Contains(key.Body.String(), before.RecoveryToken) {
		t.Fatal("confirmed recovery key unavailable")
	}
	request := map[string]any{"publisherId": before.PublisherID, "recoveryKey": before.RecoveryToken}
	sharingRequest(t, p, "POST", "/api/list-sharing/recover", request, 202)
	hub.lostRecovery = true
	p.processOnce(context.Background())
	working := cloneListSharing(s.listSharing)
	s.mu.Lock()
	s.pauseListSharingForRestoreLocked(working)
	if err = s.persistLocked(); err != nil {
		t.Fatal(err)
	}
	s.mu.Unlock()
	sharingRequest(t, p, "POST", "/api/list-sharing/recover", request, 202)
	p.processOnce(context.Background())
	if len(hub.recovered) != 2 || !bytes.Equal(hub.recovered[0], hub.recovered[1]) {
		t.Fatal("uncertain recovery credentials changed after restore")
	}
	if s.listSharing.RecoveryToken != working.PendingRecoveryToken || s.listSharing.PendingRecoveryToken != "" || s.listSharing.Generation != 2 {
		t.Fatal("recovery acknowledgement not durably applied")
	}
	if s.listSharing.Shares[0].State != "paused" || s.listSharing.Shares[0].Active {
		t.Fatal("recovery republished without fresh consent")
	}
	activateList(t, p, listSharePolicy{}, false)
	p.processOnce(context.Background())
	if s.listSharing.Shares[0].ReadToken == before.Shares[0].ReadToken {
		t.Fatal("restored link secret reused")
	}
}

func TestSharingRotationAndRemovalDoNotClaimSuccessDuringOutage(t *testing.T) {
	s, p, hub := sharingFixture(t)
	activateList(t, p, listSharePolicy{}, false)
	p.processOnce(context.Background())
	p.processOnce(context.Background())
	old := s.listSharing.Shares[0].ConfirmedURL
	oldToken := s.listSharing.Shares[0].ReadToken
	activateList(t, p, listSharePolicy{}, true)
	if s.listSharing.Shares[0].ReadToken == oldToken || s.listSharing.Shares[0].ConfirmedURL != old {
		t.Fatal("rotation did not preserve honest pending state")
	}
	hub.badPublicationAck = true
	p.processOnce(context.Background())
	if s.listSharing.Shares[0].ConfirmedURL != old || s.listSharing.Shares[0].State != "failed" {
		t.Fatal("unconfirmed rotation advertised success")
	}
	hub.badPublicationAck = false
	retryNow(s)
	p.processOnce(context.Background())
	if s.listSharing.Shares[0].ConfirmedURL == old {
		t.Fatal("confirmed rotation retained old URL")
	}
	sharingRequest(t, p, "DELETE", "/api/lists/7/sharing", nil, 202)
	if s.listSharing.Shares[0].State != "removing" || s.listSharing.Shares[0].ConfirmedURL == "" {
		t.Fatal("queued removal pretended remote completion")
	}
	p.processOnce(context.Background())
	if s.listSharing.Shares[0].State != "removed" || s.listSharing.Shares[0].ConfirmedURL != "" {
		t.Fatal("confirmed removal not applied")
	}
}
