package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

type communityRecoveryProof struct {
	Handle           string `json:"handle"`
	RecoveryToken    string `json:"recoveryToken"`
	PublisherToken   string `json:"publisherToken"`
	NewRecoveryToken string `json:"newRecoveryToken"`
}

// This hub consumes the old key before losing the first acknowledgement. Only
// the exact accepted tuple can use its receipt; a different tuple cannot rotate.
type communityRecoveryReceiptHub struct {
	mu        sync.Mutex
	oldKey    string
	publisher string
	recovery  string
	accepted  communityRecoveryProof
	calls     int
	loseFirst bool
	entered   chan struct{}
	release   chan struct{}
	published communitySnapshot
}

func (h *communityRecoveryReceiptHub) serveHTTP(w http.ResponseWriter, r *http.Request) {
	h.mu.Lock()
	defer h.mu.Unlock()
	switch r.URL.Path {
	case "/api/publisher/recover":
		var proof communityRecoveryProof
		if err := json.NewDecoder(r.Body).Decode(&proof); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		h.calls++
		first := h.accepted.PublisherToken == ""
		if first && proof.Handle == "public-reader" && proof.RecoveryToken == h.oldKey {
			h.accepted = proof
			h.publisher = proof.PublisherToken
			h.recovery = proof.NewRecoveryToken
		} else if first || proof != h.accepted {
			writeJSON(w, 401, map[string]string{"code": "invalid_recovery", "error": "invalid or consumed recovery key"})
			return
		}
		if first && h.entered != nil {
			close(h.entered)
			<-h.release
		}
		if first && h.loseFirst {
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("{"))
			return
		}
		writeJSON(w, 200, communityBinding{ProfileID: 42, Handle: proof.Handle, Generation: 2, PublicURL: "http://community.example/u/" + proof.Handle})
	case "/api/publisher/status":
		if r.Header.Get("Authorization") != "Bearer "+h.publisher {
			writeJSON(w, 401, map[string]string{"code": "unauthorized", "error": "invalid publication credential"})
			return
		}
		writeJSON(w, 200, communityBinding{ProfileID: 42, Handle: "public-reader", Generation: 2, PublicURL: "http://community.example/u/public-reader", State: "active"})
	case "/api/publisher/snapshot":
		if r.Method != http.MethodPut || r.Header.Get("Authorization") != "Bearer "+h.publisher {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		var snapshot communitySnapshot
		if err := json.NewDecoder(r.Body).Decode(&snapshot); err != nil || snapshot.Generation != 2 {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		h.published = snapshot
		writeJSON(w, 200, map[string]any{"revision": snapshot.Revision, "publishedAt": "2026-11-13T12:00:00Z"})
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}

func (h *communityRecoveryReceiptHub) snapshot() (int, string, communitySnapshot) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.calls, h.recovery, h.published
}

func communityRecoverySQLStore(t *testing.T) *store {
	t.Helper()
	fixture := communityTestStore(t)
	directory := t.TempDir()
	s, _, err := openRuntimeStore(filepath.Join(directory, "publisher.db"), filepath.Join(directory, "missing.json"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	s.mu.Lock()
	s.restoreSnapshotLocked(fixture.cloneSnapshotLocked())
	err = s.persistLocked()
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func communityRecoveryReopen(t *testing.T, p *communityPublisher) *communityPublisher {
	t.Helper()
	path := p.store.path
	if err := p.store.Close(); err != nil {
		t.Fatal(err)
	}
	s, err := newSQLiteStore(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return newCommunityPublisher(p.cfg, s)
}

func communityRecoveryRestore(t *testing.T, s *store, data []byte) {
	t.Helper()
	request := httptest.NewRequest(http.MethodPost, "/api/backup/restore", bytes.NewReader(data))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set(restoreConfirmationHeader, "replace")
	response := httptest.NewRecorder()
	(&app{store: s}).restoreBackup(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("restore: %d %s", response.Code, response.Body.String())
	}
}

func communityRecoveryAssertTuple(t *testing.T, actual, expected *communityState) {
	t.Helper()
	if actual.PublisherToken != expected.PublisherToken || actual.RecoveryToken != expected.RecoveryToken || actual.PendingRecoveryToken != expected.PendingRecoveryToken || actual.KeySalt != expected.KeySalt || actual.HubURL != expected.HubURL || actual.Configuration.Handle != expected.Configuration.Handle {
		t.Fatal("an unresolved authority tuple was replaced")
	}
}

func TestCommunityLostRecoveryResponsePreservesTupleThroughRetryAndRestore(t *testing.T) {
	for _, restore := range []bool{false, true} {
		t.Run(map[bool]string{false: "explicit-retry", true: "restore-and-fresh-consent"}[restore], func(t *testing.T) {
			s := communityRecoverySQLStore(t)
			h := &communityRecoveryReceiptHub{loseFirst: true}
			hub := httptest.NewServer(http.HandlerFunc(h.serveHTTP))
			defer hub.Close()
			p := communityTestBoundState(t, s, hub.URL)
			h.oldKey = s.community.RecoveryToken
			h.publisher = s.community.PublisherToken
			h.recovery = h.oldKey
			oldKey := h.oldKey
			configuration := communityTestConfiguration()
			preview := communityTestPreview(t, p, configuration)
			response := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/recover", map[string]string{"previewToken": preview, "recoveryKey": oldKey})
			if response.Code != http.StatusAccepted {
				t.Fatal(response.Body.String())
			}
			tuple := cloneCommunity(s.community)
			if tuple.PublisherToken == h.publisher || tuple.RecoveryToken == oldKey {
				t.Fatal("recovery did not rotate both credentials")
			}
			if response := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/recovery-key", map[string]string{}); response.Code != http.StatusNotFound {
				t.Fatal("unaccepted recovery key was downloadable")
			}
			p.processOnce(context.Background())
			_, acceptedKey, _ := h.snapshot()
			if s.community.State != "failed" || s.community.PendingRecoveryToken != oldKey || acceptedKey != tuple.RecoveryToken {
				t.Fatal("lost acknowledgement did not retain the remotely accepted tuple")
			}
			preview = communityTestPreview(t, p, configuration)
			before := cloneCommunity(s.community)
			response = communityTestRequest(t, p, http.MethodPost, "/api/public-profile/recover", map[string]string{"previewToken": preview, "recoveryKey": oldKey})
			if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "retry") || !reflect.DeepEqual(before, s.community) {
				t.Fatal("a second recovery request replaced or mutated the unresolved tuple")
			}
			p = communityRecoveryReopen(t, p)
			s = p.store
			communityRecoveryAssertTuple(t, s.community, tuple)
			preview = communityTestPreview(t, p, configuration)
			p.cfg.PublicHubURL = "https://other-hub.example"
			response = communityTestRequest(t, p, http.MethodPost, "/api/public-profile/recover", map[string]string{"previewToken": preview, "recoveryKey": oldKey})
			if response.Code != http.StatusConflict {
				t.Fatal("hub reconfiguration replaced unresolved recovery authority")
			}
			p.cfg.PublicHubURL = hub.URL
			communityRecoveryAssertTuple(t, s.community, tuple)
			expectedTitle := "Public title"
			if restore {
				staleWork := cloneCommunity(s.community)
				stalePreview := communityTestPreview(t, p, configuration)
				source := communityTestStore(t)
				donorPublisher := newCommunityPublisher(p.cfg, source)
				donorConfiguration := communityTestConfiguration()
				donorConfiguration.Handle = "donor-reader"
				communityTestActivate(t, donorPublisher, donorConfiguration)
				source.items[0].Title = "Restored approved title"
				// Even a hostile portable payload cannot install donor authority.
				donor := source.cloneSnapshotLocked()
				donor.Community.Action = "recover"
				donor.Community.PendingRecoveryToken = strings.Repeat("d", 64)
				data, err := json.Marshal(donor)
				if err != nil {
					t.Fatal(err)
				}
				communityRecoveryRestore(t, s, data)
				if s.community.Armed || s.community.State != "paused" || s.community.Action != "recover" || s.community.BindingEpoch <= staleWork.BindingEpoch {
					t.Fatal("restore failed to pause and fence the unresolved local recovery")
				}
				communityRecoveryAssertTuple(t, s.community, tuple)
				if response := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/recover", map[string]string{"previewToken": stalePreview, "recoveryKey": oldKey}); response.Code != http.StatusConflict {
					t.Fatal("pre-restore consent rearmed publication")
				}
				p = communityRecoveryReopen(t, p)
				s = p.store
				communityRecoveryAssertTuple(t, s.community, tuple)
				exported, err := s.backupSnapshot()
				if err != nil {
					t.Fatal(err)
				}
				for _, secret := range []string{tuple.PublisherToken, tuple.RecoveryToken, oldKey} {
					if bytes.Contains(exported, []byte(secret)) {
						t.Fatal("portable backup exported a paused recovery credential")
					}
				}
				var portable persistedStore
				if err := json.Unmarshal(exported, &portable); err != nil || portable.Community.Armed || portable.Community.Action != "" || portable.Community.PendingRecoveryToken != "" {
					t.Fatal("portable backup exported paused authority or outbox work")
				}
				p.processOnce(context.Background())
				calls, _, _ := h.snapshot()
				if calls != 1 {
					t.Fatal("restore or restart automatically replayed the local recovery")
				}
				if response := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/retry", map[string]string{}); response.Code != http.StatusConflict || s.community.Armed {
					t.Fatal("bare retry rearmed restored sharing")
				}
				if response := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/preview", donorConfiguration); response.Code != http.StatusConflict {
					t.Fatal("donor handle replaced the unresolved destination identity")
				}
				configuration.DisplayName = "Approved restored profile"
				preview = communityTestPreview(t, p, configuration)
				if response := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/recover", map[string]string{"previewToken": preview, "recoveryKey": strings.Repeat("e", 64)}); response.Code != http.StatusConflict || s.community.Armed {
					t.Fatal("a different key abandoned the paused recovery tuple")
				}
				response = communityTestRequest(t, p, http.MethodPost, "/api/public-profile/recover", map[string]string{"previewToken": preview, "recoveryKey": oldKey})
				if response.Code != http.StatusAccepted || !s.community.Armed {
					t.Fatalf("fresh consent could not reconcile paused recovery: %s", response.Body.String())
				}
				communityRecoveryAssertTuple(t, s.community, tuple)
				// An acknowledgement copied before restore must remain obsolete even
				// after explicit rearming of the exact same credentials.
				before := cloneCommunity(s.community)
				p.bindRemote(context.Background(), staleWork)
				if !reflect.DeepEqual(before, s.community) {
					t.Fatal("pre-restore acknowledgement crossed the binding fence")
				}
				expectedTitle = "Restored approved title"
			} else {
				response := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/retry", map[string]string{})
				if response.Code != http.StatusOK {
					t.Fatal(response.Body.String())
				}
			}
			communityRecoveryAssertTuple(t, s.community, tuple)
			if response := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/recovery-key", map[string]string{}); response.Code != http.StatusNotFound {
				t.Fatal("uncertain recovery key was exposed before a current acknowledgement")
			}
			p.processOnce(context.Background())
			if s.community.Action != "snapshot" || s.community.PendingRecoveryToken != "" || s.community.Generation != 2 || s.community.State == "published" || s.community.RecoveryToken != tuple.RecoveryToken || s.community.PublisherToken != tuple.PublisherToken {
				t.Fatal("exact receipt replay did not confirm the accepted credential pair")
			}
			response = communityTestRequest(t, p, http.MethodPost, "/api/public-profile/recovery-key", map[string]string{})
			if response.Code != http.StatusOK || strings.TrimSpace(response.Body.String()) != tuple.RecoveryToken {
				t.Fatal("confirmed recovery did not expose the accepted new recovery key")
			}
			p.processOnce(context.Background())
			_, _, published := h.snapshot()
			if s.community.State != "published" || len(published.Entries) != 1 || published.Entries[0].Title != expectedTitle || published.Profile.DisplayName != configuration.DisplayName || published.Entries[0].Key != communityEntryKey(tuple.KeySalt, 7) {
				t.Fatal("reconciliation did not publish the current approved projection with stable local mappings")
			}
			var ignored communityBinding
			err := p.requestJSON(context.Background(), http.MethodPost, "/api/publisher/recover", "", communityRecoveryProof{Handle: configuration.Handle, RecoveryToken: oldKey, PublisherToken: strings.Repeat("a", 64), NewRecoveryToken: strings.Repeat("b", 64)}, &ignored)
			if remote, ok := err.(*communityRemoteError); !ok || remote.Status != http.StatusUnauthorized {
				t.Fatal("the consumed old recovery key authorized a different credential tuple")
			}
			p = communityRecoveryReopen(t, p)
			if p.store.community.State != "published" || p.store.community.RecoveryToken != tuple.RecoveryToken || p.store.community.PendingRecoveryToken != "" {
				t.Fatal("restart lost the confirmed accepted recovery key")
			}
		})
	}
}

func TestCommunityConcurrentRecoveryCannotReplaceInflightTupleOrLoseItsAcknowledgement(t *testing.T) {
	s := communityRecoverySQLStore(t)
	h := &communityRecoveryReceiptHub{entered: make(chan struct{}), release: make(chan struct{})}
	hub := httptest.NewServer(http.HandlerFunc(h.serveHTTP))
	defer hub.Close()
	var release sync.Once
	defer release.Do(func() { close(h.release) })
	p := communityTestBoundState(t, s, hub.URL)
	h.oldKey = s.community.RecoveryToken
	h.publisher = s.community.PublisherToken
	preview := communityTestPreview(t, p, communityTestConfiguration())
	response := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/recover", map[string]string{"previewToken": preview, "recoveryKey": h.oldKey})
	if response.Code != http.StatusAccepted {
		t.Fatal(response.Body.String())
	}
	tuple := cloneCommunity(s.community)
	done := make(chan struct{})
	go func() {
		defer close(done)
		p.processOnce(context.Background())
	}()
	<-h.entered
	preview = communityTestPreview(t, p, communityTestConfiguration())
	response = communityTestRequest(t, p, http.MethodPost, "/api/public-profile/recover", map[string]string{"previewToken": preview, "recoveryKey": h.oldKey})
	release.Do(func() { close(h.release) })
	<-done
	if response.Code != http.StatusConflict {
		t.Fatal("concurrent recovery replaced an inflight tuple")
	}
	if s.community.PublisherToken != tuple.PublisherToken || s.community.RecoveryToken != tuple.RecoveryToken || s.community.PendingRecoveryToken != "" || s.community.Action != "snapshot" || s.community.Generation != 2 {
		t.Fatal("the accepted inflight acknowledgement was lost after a second recovery request")
	}
	p.processOnce(context.Background())
	if s.community.State != "published" {
		t.Fatal("the accepted inflight tuple could not publish")
	}
}

func TestCommunityRecoveryReplacementRequiresDefinitiveAuthenticatedRejection(t *testing.T) {
	s := communityRecoverySQLStore(t)
	var statusUnavailable atomic.Bool
	statusUnavailable.Store(true)
	hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/publisher/status" && statusUnavailable.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		writeJSON(w, http.StatusUnauthorized, map[string]string{"code": "invalid_recovery", "error": "invalid credential"})
	}))
	defer hub.Close()
	p := communityTestBoundState(t, s, hub.URL)
	preview := communityTestPreview(t, p, communityTestConfiguration())
	response := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/recover", map[string]string{"previewToken": preview, "recoveryKey": strings.Repeat("a", 64)})
	if response.Code != http.StatusAccepted {
		t.Fatal(response.Body.String())
	}
	tuple := cloneCommunity(s.community)
	p.processOnce(context.Background())
	if s.community.RecoveryRejected || !s.community.Armed {
		t.Fatal("unavailable authority reconciliation was treated as definitive rejection")
	}
	preview = communityTestPreview(t, p, communityTestConfiguration())
	response = communityTestRequest(t, p, http.MethodPost, "/api/public-profile/recover", map[string]string{"previewToken": preview, "recoveryKey": strings.Repeat("b", 64)})
	if response.Code != http.StatusConflict {
		t.Fatal("ambiguous rejection allowed replacing the pending tuple")
	}
	communityRecoveryAssertTuple(t, s.community, tuple)
	statusUnavailable.Store(false)
	if response := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/retry", map[string]string{}); response.Code != http.StatusOK {
		t.Fatal(response.Body.String())
	}
	p.processOnce(context.Background())
	if !s.community.RecoveryRejected || s.community.Armed {
		t.Fatal("definitive proof and publication-token rejection was not durably recorded")
	}
	p = communityRecoveryReopen(t, p)
	preview = communityTestPreview(t, p, communityTestConfiguration())
	response = communityTestRequest(t, p, http.MethodPost, "/api/public-profile/recover", map[string]string{"previewToken": preview, "recoveryKey": strings.Repeat("b", 64)})
	if response.Code != http.StatusAccepted || p.store.community.PublisherToken == tuple.PublisherToken || p.store.community.RecoveryToken == tuple.RecoveryToken || p.store.community.RecoveryRejected {
		t.Fatal("definitive rejection did not permit fresh consent with a corrected key")
	}
}

func TestCommunityRestorePreservesUnresolvedCreationAndRemovalAuthority(t *testing.T) {
	for _, removal := range []bool{false, true} {
		t.Run(map[bool]string{false: "creation", true: "removal"}[removal], func(t *testing.T) {
			s := communityRecoverySQLStore(t)
			p := newCommunityPublisher(config{PublicHubURL: "https://hub.example"}, s)
			communityTestActivate(t, p, communityTestConfiguration())
			if removal {
				if response := communityTestRequest(t, p, http.MethodDelete, "/api/public-profile", nil); response.Code != http.StatusAccepted {
					t.Fatal(response.Body.String())
				}
			}
			tuple := cloneCommunity(s.community)
			data, err := s.backupSnapshot()
			if err != nil {
				t.Fatal(err)
			}
			communityRecoveryRestore(t, s, data)
			p = communityRecoveryReopen(t, p)
			s = p.store
			communityRecoveryAssertTuple(t, s.community, tuple)
			if s.community.Armed || s.community.Action != tuple.Action || s.community.InviteCode != tuple.InviteCode {
				t.Fatal("restore discarded or armed an unresolved authority operation")
			}
			var status communityStatus
			statusResponse := communityTestRequest(t, p, http.MethodGet, "/api/public-profile", nil)
			if err := json.Unmarshal(statusResponse.Body.Bytes(), &status); err != nil || status.PendingAction != tuple.Action || !status.HandleLocked || status.State != "paused" {
				t.Fatal("paused status did not expose the safe local reconciliation action")
			}
			preview := communityTestPreview(t, p, communityTestConfiguration())
			response := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/recover", map[string]string{"previewToken": preview, "recoveryKey": tuple.RecoveryToken})
			if response.Code != http.StatusConflict {
				t.Fatal("recovery replaced unresolved creation/removal authority")
			}
			if response := communityTestRequest(t, p, http.MethodPost, "/api/public-profile/retry", map[string]string{}); response.Code != http.StatusConflict || s.community.Armed {
				t.Fatal("bare retry rearmed a restored authority operation")
			}
			originalHub := p.cfg.PublicHubURL
			p.cfg.PublicHubURL = "https://other-hub.example"
			response = communityTestRequest(t, p, http.MethodPost, "/api/public-profile/recover", map[string]string{"previewToken": preview, "recoveryKey": tuple.RecoveryToken})
			if response.Code != http.StatusConflict {
				t.Fatal("hub reconfiguration silently abandoned an unresolved identity")
			}
			p.cfg.PublicHubURL = originalHub
			if removal {
				response = communityTestRequest(t, p, http.MethodDelete, "/api/public-profile", nil)
			} else {
				response = communityTestRequest(t, p, http.MethodPost, "/api/public-profile/activate", map[string]string{"previewToken": preview, "inviteCode": ""})
			}
			if response.Code != http.StatusAccepted || !s.community.Armed || s.community.Action != tuple.Action || s.community.InviteCode != tuple.InviteCode {
				t.Fatal("explicit reconciliation did not retain the original pending operation")
			}
			communityRecoveryAssertTuple(t, s.community, tuple)
		})
	}
}
