package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func communityTestBoundState(t *testing.T, s *store, hub string) *communityPublisher {
	t.Helper()
	p := newCommunityPublisher(config{PublicHubURL: hub, PublicHubAllowHTTP: true}, s)
	communityTestActivate(t, p, communityTestConfiguration())
	s.mu.Lock()
	s.community.Action = "snapshot"
	s.community.ProfileID = 42
	s.community.Generation = 1
	s.community.InviteCode = ""
	s.community.PublicURL = "http://community.example/u/public-reader"
	err := s.persistLocked()
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func TestCommunityRemovalRequiresMatchingAcknowledgementAndCannotAutoRepublish(t *testing.T) {
	s := communityTestStore(t)
	var deletes atomic.Int32
	hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodDelete {
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			w.WriteHeader(500)
			return
		}
		if deletes.Add(1) == 1 {
			writeJSON(w, 200, map[string]any{"removed": true, "generation": 99})
			return
		}
		writeJSON(w, 200, map[string]any{"removed": true, "generation": 2})
	}))
	defer hub.Close()
	p := communityTestBoundState(t, s, hub.URL)
	response := communityTestRequest(t, p, http.MethodDelete, "/api/public-profile", nil)
	if response.Code != 202 || s.community.State != "removing" {
		t.Fatal("removal was not queued durably")
	}
	p.processOnce(context.Background())
	if s.community.State == "removed" || !s.community.Armed {
		t.Fatal("mismatching removal receipt falsely acknowledged deletion")
	}
	if response := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/retry", map[string]string{}); response.Code != 200 {
		t.Fatal(response.Body.String())
	}
	p.processOnce(context.Background())
	if s.community.State != "removed" || s.community.Armed || s.community.Action != "" {
		t.Fatal("matching removal receipt did not disarm publishing")
	}
	s.mu.Lock()
	s.items[0].Title = "Changed after removal"
	err := s.persistLocked()
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	reopened, err := newStore(s.path)
	if err != nil {
		t.Fatal(err)
	}
	p = newCommunityPublisher(p.cfg, reopened)
	p.processOnce(context.Background())
	if deletes.Load() != 2 || reopened.community.Action != "" || len(reopened.items) != 2 {
		t.Fatal("restart/mutation resurrected removed profile or changed private Library")
	}
}

func TestCommunityRetryBoundAndModerationStayTruthful(t *testing.T) {
	s := communityTestStore(t)
	var calls atomic.Int32
	var moderated atomic.Bool
	hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if moderated.Load() {
			writeJSON(w, 403, map[string]string{"error": "profile suspended", "code": "suspended"})
			return
		}
		w.WriteHeader(503)
	}))
	defer hub.Close()
	p := communityTestBoundState(t, s, hub.URL)
	for range 8 {
		s.mu.Lock()
		s.community.NextAttempt = time.Time{}
		s.mu.Unlock()
		p.processOnce(context.Background())
	}
	if calls.Load() != 6 || s.community.Attempts != 6 || s.community.State != "failed" {
		t.Fatal("automatic retries were unbounded or falsely successful")
	}
	if response := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/retry", map[string]string{}); response.Code != 200 {
		t.Fatal(response.Body.String())
	}
	p.processOnce(context.Background())
	if calls.Load() != 7 {
		t.Fatal("manual retry did not resume exhausted durable work")
	}
	moderated.Store(true)
	s.mu.Lock()
	s.community.NextAttempt = time.Time{}
	s.mu.Unlock()
	p.processOnce(context.Background())
	if s.community.State != "blocked" || !strings.Contains(s.community.LastError, "moderated") {
		t.Fatal("moderation was not truthfully blocked")
	}
	if response := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/retry", map[string]string{}); response.Code != 409 {
		t.Fatal("normal retry bypassed moderation")
	}
}

func TestCommunitySupersededSnapshotCannotAcknowledgeNewerWork(t *testing.T) {
	s := communityTestStore(t)
	entered := make(chan struct{})
	release := make(chan struct{})
	var calls atomic.Int32
	var last atomic.Value
	hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		if calls.Add(1) == 1 {
			close(entered)
			<-release
		}
		last.Store(data)
		var snapshot communitySnapshot
		_ = json.Unmarshal(data, &snapshot)
		writeJSON(w, 200, map[string]any{"revision": snapshot.Revision, "publishedAt": "2026-11-13T12:00:00Z"})
	}))
	defer hub.Close()
	p := communityTestBoundState(t, s, hub.URL)
	done := make(chan struct{})
	go func() { defer close(done); p.processOnce(context.Background()) }()
	<-entered
	s.mu.Lock()
	oldRevision := s.community.Revision
	s.items[0].Title = "New current title"
	err := s.persistLocked()
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	close(release)
	<-done
	if s.community.Action != "snapshot" || s.community.Revision != oldRevision+1 || s.community.LastPublishedAt != "" {
		t.Fatal("obsolete completion acknowledged/deleted newer work")
	}
	p.processOnce(context.Background())
	if s.community.State != "published" || !bytes.Contains(last.Load().([]byte), []byte("New current title")) {
		t.Fatal("coalesced current snapshot was not published")
	}
}

func TestCommunityBackupRestoreDisarmsSourceJobsAndSerializesRemoteWork(t *testing.T) {
	s := communityTestStore(t)
	entered := make(chan struct{})
	release := make(chan struct{})
	var calls atomic.Int32
	hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		data, _ := io.ReadAll(r.Body)
		close(entered)
		<-release
		var snapshot communitySnapshot
		_ = json.Unmarshal(data, &snapshot)
		writeJSON(w, 200, map[string]any{"revision": snapshot.Revision, "publishedAt": "2026-11-13T12:00:00Z"})
	}))
	defer hub.Close()
	p := communityTestBoundState(t, s, hub.URL)
	oldToken := s.community.PublisherToken
	backup, err := s.backupSnapshot()
	if err != nil {
		t.Fatal(err)
	}
	var restored persistedStore
	if err := json.Unmarshal(backup, &restored); err != nil {
		t.Fatal(err)
	}
	restored.Items[0].Title = "Restored title"
	restored.Community.PublisherToken = strings.Repeat("f", 64)
	restored.Community.RecoveryToken = strings.Repeat("e", 64)
	restored.Community.KeySalt = strings.Repeat("d", 64)
	restored.Community.HubURL = hub.URL
	restored.Community.Armed = true
	restored.Community.Action = "snapshot"
	backup, err = json.Marshal(restored)
	if err != nil {
		t.Fatal(err)
	}
	workDone := make(chan struct{})
	go func() { defer close(workDone); p.processOnce(context.Background()) }()
	<-entered
	restoreDone := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		req := httptest.NewRequest(http.MethodPost, "/api/backup/restore", bytes.NewReader(backup))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set(restoreConfirmationHeader, "replace")
		response := httptest.NewRecorder()
		(&app{store: s}).restoreBackup(response, req)
		restoreDone <- response
	}()
	close(release)
	<-workDone
	response := <-restoreDone
	if response.Code != 200 {
		t.Fatalf("restore failed: %d %s", response.Code, response.Body.String())
	}
	if s.community.Armed || s.community.Action != "" || s.community.State != "paused" || s.community.PublisherToken != oldToken || s.items[0].Title != "Restored title" {
		t.Fatal("restore trusted source credentials/jobs or failed to pause destination binding")
	}
	reopened, err := newStore(s.path)
	if err != nil {
		t.Fatal(err)
	}
	p = newCommunityPublisher(p.cfg, reopened)
	p.processOnce(context.Background())
	if calls.Load() != 1 {
		t.Fatal("restart republished restored state without consent")
	}
	if response := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/retry", map[string]string{}); response.Code != 409 {
		t.Fatal("manual retry rearmed restored publication without preview/recovery")
	}
}

func TestCommunityRecoveryPersistsRotationBeforeRemoteAndRequiresFreshSnapshot(t *testing.T) {
	s := communityTestStore(t)
	var key, token string
	hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/publisher/recover" {
			t.Errorf("recovery unexpectedly published snapshot in same request")
			w.WriteHeader(500)
			return
		}
		var input map[string]string
		_ = json.NewDecoder(r.Body).Decode(&input)
		reopened, err := newStore(s.path)
		if err != nil || reopened.community.PublisherToken != input["publisherToken"] || reopened.community.RecoveryToken != input["newRecoveryToken"] || reopened.community.PendingRecoveryToken != input["recoveryToken"] {
			t.Error("rotation was not durably stored before recover")
		}
		key = input["recoveryToken"]
		token = input["publisherToken"]
		writeJSON(w, 200, communityBinding{ProfileID: 42, Handle: "public-reader", Generation: 5, PublicURL: "http://community.example/u/public-reader"})
	}))
	defer hub.Close()
	p := communityTestBoundState(t, s, hub.URL)
	old := cloneCommunity(s.community)
	receipt := communityTestPreview(t, p, communityTestConfiguration())
	response := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/recover", map[string]string{"previewToken": receipt, "recoveryKey": strings.Repeat("b", 64)})
	if response.Code != 202 || s.community.PublisherToken == old.PublisherToken || s.community.State != "pending" {
		t.Fatal("recovery did not explicitly rotate and queue")
	}
	if response := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/recovery-key", map[string]string{}); response.Code == 200 {
		t.Fatal("unconfirmed recovery key was advertised as current")
	}
	p.processOnce(context.Background())
	if key != strings.Repeat("b", 64) || token == old.PublisherToken || s.community.RecoveryToken == key || !communityCredentialPattern.MatchString(s.community.RecoveryToken) || s.community.PendingRecoveryToken != "" || s.community.Action != "snapshot" || s.community.Generation != 5 || s.community.State != "pending" || len(s.community.AssetIDs) != 0 {
		t.Fatal("recovery falsely published or retained old-generation assets/credentials")
	}
	if reflect.DeepEqual(s.community, old) {
		t.Fatal("recovery did not persist new ownership")
	}
}

func TestCommunityRejectedHandleCanChangeOnlyAfterAuthenticatedReconciliation(t *testing.T) {
	for _, bound := range []bool{false, true} {
		t.Run(map[bool]string{false: "definitively-unbound", true: "prior-response-lost"}[bound], func(t *testing.T) {
			s := communityTestStore(t)
			hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/api/publisher/profiles" {
					writeJSON(w, 409, map[string]string{"error": "handle unavailable", "code": "handle_unavailable"})
					return
				}
				if r.URL.Path == "/api/publisher/status" {
					if bound {
						writeJSON(w, 200, communityBinding{ProfileID: 42, Handle: "public-reader", Generation: 1, PublicURL: "http://community.example/u/public-reader", State: "active"})
						return
					}
					writeJSON(w, 401, map[string]string{"error": "invalid publication credential"})
					return
				}
				t.Errorf("unexpected request %s", r.URL.Path)
			}))
			defer hub.Close()
			p := newCommunityPublisher(config{PublicHubURL: hub.URL, PublicHubAllowHTTP: true}, s)
			communityTestActivate(t, p, communityTestConfiguration())
			p.processOnce(context.Background())
			s.mu.RLock()
			status := p.statusLocked()
			s.mu.RUnlock()
			if bound {
				if !status.HandleLocked || s.community.ProfileID != 42 || s.community.Action != "snapshot" {
					t.Fatal("lost binding was silently abandoned")
				}
				c := communityTestConfiguration()
				c.Handle = "different-reader"
				if response := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/preview", c); response.Code != 409 {
					t.Fatal("uncertain/existing binding changed handle")
				}
			} else {
				if status.HandleLocked || status.RecoveryAvailable || !s.community.CreationRejected {
					t.Fatal("definitive rejection prevented safe correction")
				}
				c := communityTestConfiguration()
				c.Handle = "different-reader"
				communityTestActivate(t, p, c)
				if s.community.Configuration.Handle != c.Handle || !communityHandleLocked(s.community) {
					t.Fatal("fresh consent did not replace unbound rejected attempt")
				}
			}
		})
	}
}
