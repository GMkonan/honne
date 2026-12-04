package main

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"slices"
	"time"
)

type listSharingBinding struct {
	PublisherID int64  `json:"publisherId"`
	Generation  int64  `json:"generation"`
	Origin      string `json:"origin"`
}
type listSharingAck struct {
	ShareID     string `json:"shareId"`
	Generation  int64  `json:"generation"`
	Revision    int64  `json:"revision"`
	Active      bool   `json:"active"`
	ContentHash string `json:"contentHash"`
	PublishedAt string `json:"publishedAt"`
	PublicURL   string `json:"publicUrl"`
}

func (p *listSharingPublisher) run(ctx context.Context) {
	if p.transport.cfg.PublicHubURL == "" {
		return
	}
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		if ctx.Err() != nil {
			return
		}
		p.processOnce(ctx)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (p *listSharingPublisher) currentRootLocked(work *listSharingState) bool {
	c := p.transport.store.listSharing
	return c != nil && c.Armed && c.HubURL == p.transport.cfg.PublicHubURL && c.HubURL == work.HubURL && c.PublisherToken == work.PublisherToken && c.Epoch == work.Epoch && c.Action == work.Action
}

func (p *listSharingPublisher) currentShareLocked(root *listSharingState, work listShareState) int {
	if !p.currentRootLocked(root) {
		return -1
	}
	return slices.IndexFunc(p.transport.store.listSharing.Shares, func(current listShareState) bool {
		return current.ListID == work.ListID && current.Epoch == work.Epoch && current.Revision == work.Revision && current.DesiredHash == work.DesiredHash && current.Action == work.Action
	})
}

func (p *listSharingPublisher) saveLocked(previous *listSharingState) bool {
	s := p.transport.store
	if err := s.persistLocked(); err != nil {
		s.listSharing = previous
		slog.Error("list_sharing_state_persist_failed")
		return false
	}
	return true
}

func (p *listSharingPublisher) processOnce(ctx context.Context) {
	s := p.transport.store
	s.publicationMu.Lock()
	defer s.publicationMu.Unlock()
	s.mu.Lock()
	c := s.listSharing
	if c == nil || !c.Armed || c.State == "blocked" || c.HubURL != p.transport.cfg.PublicHubURL {
		s.mu.Unlock()
		return
	}
	root := cloneListSharing(c)
	if root.Action != "" && (root.Attempts >= 6 || time.Now().Before(root.NextAttempt)) {
		s.mu.Unlock()
		return
	}
	index := -1
	if root.Action == "" {
		index = slices.IndexFunc(root.Shares, func(share listShareState) bool {
			return share.Action != "" && share.State != "paused" && share.State != "blocked" && share.Attempts < 6 && !time.Now().Before(share.NextAttempt)
		})
	}
	if root.Action == "" && index < 0 {
		if time.Since(p.lastStatus) < 30*time.Second {
			s.mu.Unlock()
			return
		}
		p.lastStatus = time.Now()
	}
	operation, cancel := context.WithTimeout(ctx, 45*time.Second)
	s.listSharingCancel = cancel
	s.mu.Unlock()
	defer cancel()
	if root.Action != "" {
		p.bind(operation, root)
		return
	}
	if index < 0 {
		p.refreshStatus(operation, root)
		return
	}
	p.publish(operation, root, root.Shares[index])
}

func (p *listSharingPublisher) refreshStatus(ctx context.Context, work *listSharingState) {
	var receipt listSharingBinding
	err := p.transport.requestJSON(ctx, http.MethodGet, "/api/list-publisher/status", work.PublisherToken, nil, &receipt)
	if err == nil && (receipt.PublisherID != work.PublisherID || receipt.Generation != work.Generation || receipt.Origin != work.Origin) {
		err = &communityRemoteError{Status: 401}
	}
	if err != nil {
		p.fail(work, nil, err)
		return
	}
	s := p.transport.store
	s.mu.Lock()
	defer s.mu.Unlock()
	if !p.currentRootLocked(work) || s.listSharing.LastError == "" {
		return
	}
	previous := cloneListSharing(s.listSharing)
	s.listSharing.State = "ready"
	s.listSharing.LastError = ""
	s.listSharing.Attempts = 0
	p.saveLocked(previous)
}

func listSnapshotDigest(payload []byte) (string, error) {
	var snapshot listSharedSnapshot
	if err := decodeStrictSQLitePayload(string(payload), &snapshot); err != nil {
		return "", err
	}
	snapshot.Generation, snapshot.Revision = 0, 0
	snapshot.ReadToken = communityDigest([]byte(snapshot.ReadToken))
	canonical, err := json.Marshal(snapshot)
	if err != nil {
		return "", err
	}
	return communityDigest(canonical), nil
}

func (p *listSharingPublisher) bind(ctx context.Context, work *listSharingState) {
	var receipt listSharingBinding
	var err error
	if work.Action == "register" {
		body := struct {
			InviteCode     string `json:"inviteCode"`
			PublisherToken string `json:"publisherToken"`
			RecoveryToken  string `json:"recoveryToken"`
		}{work.InviteCode, work.PublisherToken, work.RecoveryToken}
		err = p.transport.requestJSON(ctx, http.MethodPost, "/api/list-publisher/register", "", body, &receipt)
	} else {
		body := struct {
			PublisherID      int64  `json:"publisherId"`
			RecoveryToken    string `json:"recoveryToken"`
			PublisherToken   string `json:"publisherToken"`
			NewRecoveryToken string `json:"newRecoveryToken"`
		}{work.PublisherID, work.RecoveryToken, work.PublisherToken, work.PendingRecoveryToken}
		err = p.transport.requestJSON(ctx, http.MethodPost, "/api/list-publisher/recover", "", body, &receipt)
	}
	origin, originErr := listSharingOrigin(receipt.Origin, p.transport.cfg.PublicHubAllowHTTP)
	if err == nil && (receipt.PublisherID < 1 || receipt.Generation < 1 || originErr != nil || (work.PublisherID > 0 && receipt.PublisherID != work.PublisherID) || (work.Action == "recover" && receipt.Generation <= work.Generation)) {
		err = errors.New("invalid list publisher acknowledgement")
	}
	if err != nil {
		p.fail(work, nil, err)
		return
	}
	s := p.transport.store
	s.mu.Lock()
	defer s.mu.Unlock()
	if !p.currentRootLocked(work) {
		return
	}
	previous := cloneListSharing(s.listSharing)
	c := s.listSharing
	c.PublisherID = receipt.PublisherID
	c.Generation = receipt.Generation
	c.Origin = origin
	c.Action = ""
	c.State = "ready"
	c.InviteCode = ""
	c.Attempts = 0
	c.NextAttempt = time.Time{}
	c.LastError = ""
	c.CreationRejected = false
	if work.Action == "recover" {
		c.RecoveryToken = c.PendingRecoveryToken
		c.PendingRecoveryToken = ""
		c.AssetIDs = nil
	}
	p.saveLocked(previous)
}

func (p *listSharingPublisher) fail(root *listSharingState, share *listShareState, err error) {
	s := p.transport.store
	s.mu.Lock()
	defer s.mu.Unlock()
	if !p.currentRootLocked(root) {
		return
	}
	index := -1
	if share != nil {
		index = p.currentShareLocked(root, *share)
		if index < 0 {
			return
		}
	}
	previous := cloneListSharing(s.listSharing)
	c := s.listSharing
	var remote *communityRemoteError
	if errors.As(err, &remote) && (remote.Status == 401 || remote.Status == 403) && root.Action == "" {
		c.State = "blocked"
		c.LastError = "Sharing ownership is no longer active. Explicit recovery is required."
		p.saveLocked(previous)
		return
	}
	if share == nil {
		c.State = "failed"
		c.Attempts = min(6, c.Attempts+1)
		c.NextAttempt = time.Now().Add(time.Second * time.Duration(1<<c.Attempts))
		c.LastError = "Sharing connection was not confirmed. Retry the saved ownership operation."
		if remote != nil && ((root.Action == "register" && remote.Code == "invalid_invite") || (root.Action == "recover" && remote.Code == "invalid_recovery")) {
			c.CreationRejected = true
			c.LastError = "The hub rejected the invitation or recovery proof. Correct it without replacing the pending credentials."
		}
	} else {
		current := &c.Shares[index]
		current.State = "failed"
		current.Attempts = min(6, current.Attempts+1)
		current.NextAttempt = time.Now().Add(time.Second * time.Duration(1<<current.Attempts))
		current.LastError = "List publication was not confirmed. The last accepted copy may still be visible."
		if current.Action == "remove" || current.Action == "rotate" {
			current.LastError = "The link operation was not confirmed. The previous link may still work."
		}
		if remote != nil && remote.Code == "missing_asset" {
			current.Prepared = nil
			c.AssetIDs = nil
		}
	}
	p.saveLocked(previous)
}

func (p *listSharingPublisher) publish(ctx context.Context, root *listSharingState, work listShareState) {
	s := p.transport.store
	payload := work.Prepared
	if len(payload) == 0 {
		s.mu.RLock()
		index := p.currentShareLocked(root, work)
		if index < 0 {
			s.mu.RUnlock()
			return
		}
		snapshot, entries, _, err := s.listProjectionLocked(root, work)
		s.mu.RUnlock()
		if err != nil {
			p.fail(root, &work, err)
			return
		}
		assets := root.AssetIDs
		if assets == nil {
			assets = map[string]string{}
		}
		coverCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
		for i, entry := range entries {
			if coverCtx.Err() != nil {
				break
			}
			if entry.CoverURL == "" {
				continue
			}
			key := "url:" + communityDigest([]byte(entry.CoverURL))
			if id := assets[key]; communityCredentialPattern.MatchString(id) {
				snapshot.Entries[i].CoverAssetID = id
				continue
			}
			data, mime, err := p.transport.images.load(coverCtx, entry.CoverURL)
			if err != nil {
				continue
			}
			var receipt struct {
				AssetID string `json:"assetId"`
			}
			if err = p.transport.request(coverCtx, http.MethodPost, "/api/list-publisher/assets", root.PublisherToken, data, mime, &receipt); err != nil || !communityCredentialPattern.MatchString(receipt.AssetID) {
				continue
			}
			snapshot.Entries[i].CoverAssetID = receipt.AssetID
			assets[key] = receipt.AssetID
		}
		cancelled := errors.Is(coverCtx.Err(), context.Canceled)
		cancel()
		if cancelled {
			return
		}
		payload, err = json.Marshal(snapshot)
		if err != nil || len(payload) > 8<<20 {
			p.fail(root, &work, errors.New("list publication exceeds its size limit"))
			return
		}
		s.mu.Lock()
		index = p.currentShareLocked(root, work)
		if index < 0 {
			s.mu.Unlock()
			return
		}
		var pendingBytes int
		for _, share := range s.listSharing.Shares {
			pendingBytes += len(share.Prepared)
		}
		if pendingBytes+len(payload) > 8<<20 {
			s.mu.Unlock()
			p.fail(root, &work, errors.New("pending publication quota reached"))
			return
		}
		previous := cloneListSharing(s.listSharing)
		s.listSharing.Shares[index].Prepared = payload
		if len(assets) > 10000 {
			assets = nil
		}
		s.listSharing.AssetIDs = assets
		saved := p.saveLocked(previous)
		s.mu.Unlock()
		if !saved {
			return
		}
	}
	s.mu.RLock()
	current := p.currentShareLocked(root, work) >= 0
	s.mu.RUnlock()
	if !current {
		return
	}
	var receipt listSharingAck
	err := p.transport.request(ctx, http.MethodPut, "/api/list-publisher/lists/"+work.Slug, root.PublisherToken, payload, "application/json", &receipt)
	if err == nil {
		_, dateErr := time.Parse(time.RFC3339Nano, receipt.PublishedAt)
		expected, digestErr := listSnapshotDigest(payload)
		if receipt.ShareID != work.Slug || receipt.Generation != root.Generation || receipt.Revision != work.Revision || receipt.Active != work.Active || receipt.PublicURL != root.Origin+"/l/"+work.Slug || receipt.ContentHash != expected || digestErr != nil || dateErr != nil {
			err = errors.New("invalid list publication acknowledgement")
		}
	}
	if err != nil {
		p.fail(root, &work, err)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	index := p.currentShareLocked(root, work)
	if index < 0 {
		return
	}
	previous := cloneListSharing(s.listSharing)
	share := &s.listSharing.Shares[index]
	share.Action = ""
	share.Prepared = nil
	share.Attempts = 0
	share.NextAttempt = time.Time{}
	share.LastError = ""
	share.LastPublishedAt = receipt.PublishedAt
	if work.Active {
		share.State = "published"
		share.ConfirmedURL = receipt.PublicURL + "#" + work.ReadToken
	} else {
		share.State = "removed"
		share.ConfirmedURL = ""
	}
	p.saveLocked(previous)
}
