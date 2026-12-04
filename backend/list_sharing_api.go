package main

import (
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"sync"
	"time"
)

type listSharingReceipt struct {
	ListID     int
	Policy     listSharePolicy
	Salt       string
	Hash       string
	RootEpoch  int64
	ShareEpoch int64
	Expires    time.Time
}

type listSharingPublisher struct {
	lastStatus time.Time
	transport  *communityPublisher
	mu         sync.Mutex
	receipts   map[string]listSharingReceipt
}

func newListSharingPublisher(transport *communityPublisher) *listSharingPublisher {
	return &listSharingPublisher{transport: transport, receipts: map[string]listSharingReceipt{}}
}

func (p *listSharingPublisher) register(mux *http.ServeMux) {
	handle := func(pattern string, handler http.HandlerFunc) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("X-Content-Type-Options", "nosniff")
			w.Header().Set("Referrer-Policy", "no-referrer")
			handler(w, r)
		})
	}
	handle("GET /api/list-sharing", p.statusHandler)
	handle("POST /api/list-sharing/recover", p.recoverHandler)
	handle("POST /api/list-sharing/recovery-key", p.recoveryKeyHandler)
	handle("POST /api/lists/{id}/sharing/preview", p.previewHandler)
	handle("POST /api/lists/{id}/sharing", p.activateHandler)
	handle("POST /api/lists/{id}/sharing/retry", p.retryHandler)
	handle("DELETE /api/lists/{id}/sharing", p.removeHandler)
}

type listShareStatus struct {
	ListID          int             `json:"listId"`
	Policy          listSharePolicy `json:"policy"`
	Active          bool            `json:"active"`
	State           string          `json:"state"`
	PendingAction   string          `json:"pendingAction"`
	PublicURL       string          `json:"publicUrl"`
	LastPublishedAt string          `json:"lastPublishedAt"`
	LastError       string          `json:"lastError"`
}

type listSharingStatus struct {
	Available         bool              `json:"available"`
	HubURL            string            `json:"hubUrl"`
	State             string            `json:"state"`
	PendingAction     string            `json:"pendingAction"`
	PublisherID       int64             `json:"publisherId"`
	LastError         string            `json:"lastError"`
	RecoveryAvailable bool              `json:"recoveryAvailable"`
	Shares            []listShareStatus `json:"shares"`
}

func (p *listSharingPublisher) statusLocked() listSharingStatus {
	status := listSharingStatus{Available: p.transport.cfg.PublicHubURL != "", HubURL: p.transport.cfg.PublicHubURL, State: "disabled", Shares: []listShareStatus{}}
	c := p.transport.store.listSharing
	if c == nil {
		return status
	}
	status.State, status.PendingAction, status.PublisherID, status.LastError = c.State, c.Action, c.PublisherID, c.LastError
	status.RecoveryAvailable = c.PublisherID > 0 && c.RecoveryToken != "" && c.PendingRecoveryToken == "" && c.Action == ""
	if c.Origin != "" {
		status.HubURL = c.Origin
	}
	if c.HubURL != "" && c.HubURL != p.transport.cfg.PublicHubURL {
		status.State = "paused"
		status.LastError = "The configured hub changed. Reconcile ownership with the original hub before sharing."
	}
	for _, share := range c.Shares {
		status.Shares = append(status.Shares, listShareStatus{share.ListID, share.Policy, share.Active, share.State, share.Action, share.ConfirmedURL, share.LastPublishedAt, share.LastError})
	}
	return status
}

func (p *listSharingPublisher) statusHandler(w http.ResponseWriter, _ *http.Request) {
	p.transport.store.mu.RLock()
	status := p.statusLocked()
	p.transport.store.mu.RUnlock()
	writeJSON(w, 200, status)
}

func (p *listSharingPublisher) allowed(w http.ResponseWriter, r *http.Request) bool {
	if r.Header.Get("X-Honne-List-Sharing") != "1" || r.Header.Get("Sec-Fetch-Site") == "cross-site" {
		writeError(w, 403, "same-origin list-sharing confirmation is required")
		return false
	}
	if origin := r.Header.Get("Origin"); origin != "" {
		scheme := "http"
		if r.TLS != nil {
			scheme = "https"
		}
		u, err := url.Parse(origin)
		if origin != p.transport.cfg.AllowedOrigin && (err != nil || u.User != nil || u.Host != r.Host || u.Scheme != scheme || u.Path != "" || u.RawQuery != "" || u.Fragment != "") {
			writeError(w, 403, "cross-origin list-sharing requests are not allowed")
			return false
		}
	}
	if p.transport.cfg.PublicHubURL == "" {
		writeError(w, 503, "The instance operator has not configured a sharing hub yet.")
		return false
	}
	return true
}

func sharingListID(w http.ResponseWriter, r *http.Request) (int, bool) {
	id, err := strconv.Atoi(r.PathValue("id"))
	if err != nil || id < 1 {
		writeError(w, 400, "invalid list identifier")
		return 0, false
	}
	return id, true
}

func (p *listSharingPublisher) previewHandler(w http.ResponseWriter, r *http.Request) {
	if !p.allowed(w, r) {
		return
	}
	id, ok := sharingListID(w, r)
	if !ok {
		return
	}
	var policy listSharePolicy
	if !communityDecode(w, r, &policy) {
		return
	}
	s := p.transport.store
	s.mu.RLock()
	c := s.listSharing
	salt := p.transport.previewSalt
	var rootEpoch, shareEpoch int64
	if c != nil {
		rootEpoch = c.Epoch
		if c.KeySalt != "" {
			salt = c.KeySalt
		}
		for _, share := range c.Shares {
			if share.ListID == id {
				shareEpoch = share.Epoch
			}
		}
	}
	if salt == "" {
		s.mu.RUnlock()
		writeError(w, 500, "secure preview is unavailable")
		return
	}
	candidate := listShareState{ListID: id, Policy: policy, Active: true}
	snapshot, entries, hash, err := s.listProjectionLocked(&listSharingState{KeySalt: salt}, candidate)
	s.mu.RUnlock()
	if err != nil {
		status := 422
		if errors.Is(err, errPersonalListNotFound) {
			status = 404
		}
		writeError(w, status, err.Error())
		return
	}
	token, err := communityRandomToken()
	if err != nil {
		writeError(w, 500, "secure preview is unavailable")
		return
	}
	p.mu.Lock()
	for key, receipt := range p.receipts {
		if time.Now().After(receipt.Expires) {
			delete(p.receipts, key)
		}
	}
	if len(p.receipts) >= 32 {
		p.mu.Unlock()
		writeError(w, 429, "too many sharing previews; try again shortly")
		return
	}
	p.receipts[token] = listSharingReceipt{id, policy, salt, hash, rootEpoch, shareEpoch, time.Now().Add(5 * time.Minute)}
	p.mu.Unlock()
	writeJSON(w, 200, struct {
		PreviewToken string                   `json:"previewToken"`
		Name         string                   `json:"name"`
		Description  string                   `json:"description"`
		Policy       listSharePolicy          `json:"policy"`
		Entries      []listSharedPreviewEntry `json:"entries"`
	}{token, snapshot.Name, snapshot.Description, policy, entries})
}

func (p *listSharingPublisher) activateHandler(w http.ResponseWriter, r *http.Request) {
	if !p.allowed(w, r) {
		return
	}
	id, ok := sharingListID(w, r)
	if !ok {
		return
	}
	var input struct {
		PreviewToken string `json:"previewToken"`
		InviteCode   string `json:"inviteCode"`
		RenewLink    bool   `json:"renewLink"`
	}
	if !communityDecode(w, r, &input) {
		return
	}
	p.mu.Lock()
	receipt, exists := p.receipts[input.PreviewToken]
	p.mu.Unlock()
	if !exists || receipt.ListID != id || time.Now().After(receipt.Expires) {
		writeError(w, 409, "Preview this list again before sharing.")
		return
	}
	s := p.transport.store
	s.mu.Lock()
	defer s.mu.Unlock()
	original := cloneListSharing(s.listSharing)
	c := cloneListSharing(s.listSharing)
	if c == nil {
		c = &listSharingState{State: "disabled", Shares: []listShareState{}}
	}
	if !listSharingEpochAvailable(w, c) {
		return
	}
	if c.Epoch != receipt.RootEpoch || c.Action == "recover" || c.State == "blocked" || (c.HubURL != "" && c.HubURL != p.transport.cfg.PublicHubURL) {
		writeError(w, 409, "Sharing ownership changed. Reconcile it and preview the list again.")
		return
	}
	index := slices.IndexFunc(c.Shares, func(share listShareState) bool { return share.ListID == id })
	share := listShareState{ListID: id, State: "disabled"}
	if index >= 0 {
		share = c.Shares[index]
	}
	if share.Epoch != receipt.ShareEpoch || (share.Action == "remove" && share.State != "removed") {
		writeError(w, 409, "Reconcile the pending list operation and preview again.")
		return
	}
	_, _, hash, err := s.listProjectionLocked(&listSharingState{KeySalt: receipt.Salt}, listShareState{ListID: id, Policy: receipt.Policy, Active: true})
	if err != nil || hash != receipt.Hash {
		writeError(w, 409, "The list changed. Preview its current contents before sharing.")
		return
	}
	if c.PublisherToken == "" {
		if c.PublisherID != 0 {
			writeError(w, 409, "Recover list-sharing ownership before activating a restored list.")
			return
		}
		if !communityCredentialPattern.MatchString(input.InviteCode) {
			writeError(w, 422, "An operator invitation is required for the first shared list.")
			return
		}
		c.PublisherToken, err = communityRandomToken()
		if err == nil {
			c.RecoveryToken, err = communityRandomToken()
		}
		if err != nil {
			writeError(w, 500, "could not prepare sharing ownership")
			return
		}
		c.KeySalt = receipt.Salt
		c.HubURL = p.transport.cfg.PublicHubURL
		c.InviteCode = input.InviteCode
		c.Action = "register"
	} else if c.Action == "register" && input.InviteCode != "" && input.InviteCode != c.InviteCode {
		if !c.CreationRejected || !communityCredentialPattern.MatchString(input.InviteCode) {
			writeError(w, 409, "Retry the unresolved invitation with the existing ownership tuple.")
			return
		}
		c.InviteCode = input.InviteCode
	}
	if index < 0 && len(c.Shares) >= 5000 {
		writeError(w, 422, "list-sharing quota reached")
		return
	}
	if share.Slug == "" {
		share.Slug, err = communityRandomToken()
	}
	if err == nil && (share.ReadToken == "" || input.RenewLink || share.State == "removed" || share.State == "paused") {
		share.ReadToken, err = communityRandomToken()
	}
	if err != nil {
		writeError(w, 500, "could not prepare the share link")
		return
	}
	share.Policy = receipt.Policy
	share.Active = true
	share.State = "pending"
	share.Action = "publish"
	if input.RenewLink {
		share.Action = "rotate"
	}
	share.DesiredHash = ""
	share.Prepared = nil
	share.LastError = ""
	share.Attempts = 0
	share.NextAttempt = time.Time{}
	if index < 0 {
		c.Shares = append(c.Shares, share)
	} else {
		c.Shares[index] = share
	}
	c.Armed = true
	c.State = "ready"
	if c.Action != "" {
		c.State = "pending"
	}
	c.CreationRejected = false
	if s.listSharingCancel != nil {
		s.listSharingCancel()
	}
	c.Epoch++
	c.Attempts = 0
	c.NextAttempt = time.Time{}
	c.LastError = ""
	s.listSharing = c
	if err = s.persistLocked(); err != nil {
		s.listSharing = original
		writeError(w, 500, "could not save list-sharing confirmation")
		return
	}
	p.mu.Lock()
	delete(p.receipts, input.PreviewToken)
	p.mu.Unlock()
	writeJSON(w, 202, p.statusLocked())
}

func (p *listSharingPublisher) removeHandler(w http.ResponseWriter, r *http.Request) {
	if !p.allowed(w, r) {
		return
	}
	id, ok := sharingListID(w, r)
	if !ok {
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1))
	if err != nil || len(body) > 0 {
		writeError(w, 400, "removal requires an empty body")
		return
	}
	s := p.transport.store
	s.mu.Lock()
	defer s.mu.Unlock()
	original := cloneListSharing(s.listSharing)
	c := cloneListSharing(original)
	if c == nil {
		writeJSON(w, 200, p.statusLocked())
		return
	}
	if c.HubURL != p.transport.cfg.PublicHubURL || c.Action == "recover" || c.PublisherToken == "" {
		writeError(w, 409, "Reconcile sharing ownership before removing this link.")
		return
	}
	if !listSharingEpochAvailable(w, c) {
		return
	}
	index := slices.IndexFunc(c.Shares, func(share listShareState) bool { return share.ListID == id })
	if index < 0 {
		writeJSON(w, 200, p.statusLocked())
		return
	}
	share := &c.Shares[index]
	if share.State == "removed" {
		writeJSON(w, 200, p.statusLocked())
		return
	}
	share.Active = false
	share.Action = "remove"
	share.State = "removing"
	share.DesiredHash = ""
	share.Prepared = nil
	share.Attempts = 0
	share.NextAttempt = time.Time{}
	c.Armed = true
	if s.listSharingCancel != nil {
		s.listSharingCancel()
	}
	c.Epoch++
	c.Attempts = 0
	c.NextAttempt = time.Time{}
	if c.Action != "" {
		c.State = "pending"
	} else {
		c.State = "ready"
	}
	s.listSharing = c
	if err = s.persistLocked(); err != nil {
		s.listSharing = original
		writeError(w, 500, "could not queue confirmed list removal")
		return
	}
	writeJSON(w, 202, p.statusLocked())
}

func (p *listSharingPublisher) retryHandler(w http.ResponseWriter, r *http.Request) {
	if !p.allowed(w, r) {
		return
	}
	if !emptySharingBody(w, r) {
		return
	}
	id, ok := sharingListID(w, r)
	if !ok {
		return
	}
	s := p.transport.store
	s.mu.Lock()
	defer s.mu.Unlock()
	original := cloneListSharing(s.listSharing)
	c := cloneListSharing(original)
	if c == nil || !c.Armed || c.State == "paused" || c.State == "blocked" || c.HubURL != p.transport.cfg.PublicHubURL {
		writeError(w, 409, "Preview or recover sharing before retrying.")
		return
	}
	index := slices.IndexFunc(c.Shares, func(share listShareState) bool { return share.ListID == id })
	if index < 0 || c.Shares[index].State == "paused" {
		writeError(w, 409, "Preview this list before sharing again.")
		return
	}
	if c.Action != "" {
		c.State = "pending"
		c.Attempts = 0
		c.NextAttempt = time.Time{}
	}
	share := &c.Shares[index]
	share.Attempts = 0
	share.NextAttempt = time.Time{}
	share.LastError = ""
	if share.Action != "" {
		share.State = "pending"
		if share.Action == "remove" {
			share.State = "removing"
		}
	}
	s.listSharing = c
	if err := s.persistLocked(); err != nil {
		s.listSharing = original
		writeError(w, 500, "could not save sharing retry")
		return
	}
	writeJSON(w, 202, p.statusLocked())
}

func (p *listSharingPublisher) recoverHandler(w http.ResponseWriter, r *http.Request) {
	if !p.allowed(w, r) {
		return
	}
	var input struct {
		PublisherID int64  `json:"publisherId"`
		RecoveryKey string `json:"recoveryKey"`
	}
	if !communityDecode(w, r, &input) {
		return
	}
	if input.PublisherID < 1 || !communityCredentialPattern.MatchString(input.RecoveryKey) {
		writeError(w, 422, "Provide the publisher ID and saved list-sharing recovery key.")
		return
	}
	s := p.transport.store
	s.mu.Lock()
	defer s.mu.Unlock()
	original := cloneListSharing(s.listSharing)
	c := cloneListSharing(original)
	if c == nil {
		c = &listSharingState{State: "paused", Shares: []listShareState{}}
	}
	if !listSharingEpochAvailable(w, c) {
		return
	}
	if (c.HubURL != "" && c.HubURL != p.transport.cfg.PublicHubURL) || (c.PublisherID > 0 && c.PublisherID != input.PublisherID) || c.Action == "register" {
		writeError(w, 409, "Reconcile the original hub or unresolved registration first.")
		return
	}
	var err error
	if c.Action == "recover" {
		if c.RecoveryToken != input.RecoveryKey && !c.CreationRejected {
			writeError(w, 409, "Retry recovery using the original proof and pending credential tuple.")
			return
		}
	} else {
		c.PublisherToken, err = communityRandomToken()
		if err == nil {
			c.PendingRecoveryToken, err = communityRandomToken()
		}
		if c.KeySalt == "" && err == nil {
			c.KeySalt, err = communityRandomToken()
		}
		if err != nil {
			writeError(w, 500, "could not prepare recovery")
			return
		}
	}
	c.HubURL = p.transport.cfg.PublicHubURL
	c.PublisherID = input.PublisherID
	c.RecoveryToken = input.RecoveryKey
	c.Action = "recover"
	c.Armed = true
	c.State = "pending"
	c.CreationRejected = false
	if s.listSharingCancel != nil {
		s.listSharingCancel()
	}
	c.Epoch++
	c.Attempts = 0
	c.NextAttempt = time.Time{}
	c.LastError = ""
	for i := range c.Shares {
		share := &c.Shares[i]
		share.Active = false
		share.State = "paused"
		share.Action = ""
		share.Prepared = nil
		share.ReadToken = ""
		share.ConfirmedURL = ""
		share.Revision = 0
		share.Epoch = min(share.Epoch+1, math.MaxInt64-1)
		share.DesiredHash = ""
	}
	s.listSharing = c
	if err = s.persistLocked(); err != nil {
		s.listSharing = original
		writeError(w, 500, "could not save recovery confirmation")
		return
	}
	writeJSON(w, 202, p.statusLocked())
}

func (p *listSharingPublisher) recoveryKeyHandler(w http.ResponseWriter, r *http.Request) {
	if !p.allowed(w, r) {
		return
	}
	if !emptySharingBody(w, r) {
		return
	}
	s := p.transport.store
	s.mu.RLock()
	defer s.mu.RUnlock()
	if !p.statusLocked().RecoveryAvailable {
		writeError(w, 409, "A confirmed list-sharing recovery key is not available yet.")
		return
	}
	c := s.listSharing
	w.Header().Set("Content-Disposition", `attachment; filename="honne-list-sharing-recovery.json"`)
	writeJSON(w, 200, struct {
		Format      string `json:"format"`
		Origin      string `json:"origin"`
		PublisherID int64  `json:"publisherId"`
		RecoveryKey string `json:"recoveryKey"`
	}{"honne-list-sharing-recovery-v1", c.Origin, c.PublisherID, c.RecoveryToken})
}

func listSharingOrigin(raw string, allowHTTP bool) (string, error) {
	canonical, err := validateCommunityHubURL(raw, allowHTTP)
	u, parseErr := url.Parse(raw)
	if err != nil || canonical == "" || parseErr != nil || u.RawPath != "" || u.RawFragment != "" || u.Fragment != "" {
		return "", fmt.Errorf("invalid sharing hub origin")
	}
	return canonical, nil
}

func emptySharingBody(w http.ResponseWriter, r *http.Request) bool {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1))
	if err != nil || len(body) != 0 {
		writeError(w, 400, "this sharing operation requires an empty body")
		return false
	}
	return true
}

func listSharingEpochAvailable(w http.ResponseWriter, state *listSharingState) bool {
	if state != nil && state.Epoch >= math.MaxInt64-1 {
		writeError(w, http.StatusConflict, "List-sharing ownership counters are exhausted.")
		return false
	}
	return true
}
