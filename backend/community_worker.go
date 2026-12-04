package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"time"
)

type communityRemoteError struct {
	Status int
	Code   string
}

func (e *communityRemoteError) Error() string { return "community hub rejected the operation" }

type communityBinding struct {
	ProfileID   int64  `json:"profileId"`
	Handle      string `json:"handle"`
	Generation  int64  `json:"generation"`
	PublicURL   string `json:"publicUrl"`
	State       string `json:"state"`
	Revision    int64  `json:"revision"`
	PublishedAt string `json:"publishedAt"`
}

func (p *communityPublisher) request(ctx context.Context, method, path, token string, body []byte, contentType string, target any) error {
	req, err := http.NewRequestWithContext(ctx, method, p.cfg.PublicHubURL+path, bytes.NewReader(body))
	if err != nil {
		return errors.New("could not prepare community request")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	req.Header.Set("Accept", "application/json")
	response, err := p.client.Do(req)
	if err != nil {
		return errors.New("community hub unavailable; local Library remains usable")
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, (1<<20)+1))
	if err != nil || len(data) > 1<<20 {
		return errors.New("community hub returned an invalid response")
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		var remote struct {
			Code string `json:"code"`
		}
		_ = json.Unmarshal(data, &remote)
		return &communityRemoteError{Status: response.StatusCode, Code: remote.Code}
	}
	if target != nil && json.Unmarshal(data, target) != nil {
		return errors.New("community hub returned an invalid response")
	}
	return nil
}

func (p *communityPublisher) requestJSON(ctx context.Context, method, path, token string, body, target any) error {
	var data []byte
	var err error
	if body != nil {
		data, err = json.Marshal(body)
		if err != nil {
			return errors.New("could not encode public snapshot")
		}
	}
	if len(data) > 8<<20 {
		return errors.New("public snapshot exceeds 8 MiB")
	}
	return p.request(ctx, method, path, token, data, "application/json", target)
}

func (p *communityPublisher) run(ctx context.Context) {
	if p.cfg.PublicHubURL == "" {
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

func (p *communityPublisher) currentLocked(work *communityState) bool {
	c := p.store.community
	return c != nil && c.Armed && c.HubURL == p.cfg.PublicHubURL && c.Epoch == work.Epoch && c.PublisherToken == work.PublisherToken && c.Action == work.Action
}

func (p *communityPublisher) persistWorkerLocked(previous *communityState) bool {
	if err := p.store.persistLocked(); err != nil {
		p.store.community = previous
		slog.Error("community_state_persist_failed")
		return false
	}
	return true
}

// publicationMu serializes remote work with source-backup restore, not normal
// Library edits. The store mutex is released before every external operation.
func (p *communityPublisher) processOnce(ctx context.Context) {
	p.store.publicationMu.Lock()
	defer p.store.publicationMu.Unlock()
	p.store.mu.Lock()
	c := p.store.community
	if c == nil || !c.Armed || c.HubURL != p.cfg.PublicHubURL || c.State == "blocked" {
		p.store.mu.Unlock()
		return
	}
	if c.Action == "" {
		work := cloneCommunity(c)
		p.store.mu.Unlock()
		if time.Since(p.lastStatus) >= 30*time.Second {
			p.lastStatus = time.Now()
			p.refreshRemoteStatus(ctx, work)
		}
		return
	}
	if c.Attempts >= 6 || time.Now().Before(c.NextAttempt) {
		p.store.mu.Unlock()
		return
	}
	previous := cloneCommunity(c)
	if c.Action != "delete" {
		c.State = "publishing"
	}
	if !p.persistWorkerLocked(previous) {
		p.store.mu.Unlock()
		return
	}
	work := cloneCommunity(c)
	p.store.mu.Unlock()
	if ctx.Err() != nil {
		return
	}
	operationCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	switch work.Action {
	case "create", "recover":
		p.bindRemote(operationCtx, work)
	case "snapshot":
		p.publishSnapshot(operationCtx, work)
	case "delete":
		if work.ProfileID == 0 {
			// Resolve uncertain create/recover with the already persisted tokens.
			// The profile remains invisible; only then request a scoped deletion.
			p.bindRemote(operationCtx, work)
			return
		}
		var receipt struct {
			Removed    bool  `json:"removed"`
			Generation int64 `json:"generation"`
		}
		err := p.requestJSON(operationCtx, http.MethodDelete, "/api/publisher/profile", work.PublisherToken, nil, &receipt)
		if err == nil && (!receipt.Removed || receipt.Generation != work.Generation+1) {
			err = errors.New("community removal acknowledgement did not match the retired generation")
		}
		if err != nil {
			p.fail(work, err)
			return
		}
		p.store.mu.Lock()
		defer p.store.mu.Unlock()
		if !p.currentLocked(work) {
			return
		}
		previous := cloneCommunity(p.store.community)
		c := p.store.community
		c.Armed = false
		c.State = "removed"
		c.Action = ""
		c.Generation = receipt.Generation
		c.Epoch++
		c.Prepared = nil
		c.AssetIDs = nil
		c.InviteCode = ""
		c.PendingRecoveryToken = ""
		c.LastError = ""
		c.Attempts = 0
		p.persistWorkerLocked(previous)
	}
}

func (p *communityPublisher) validBinding(binding communityBinding, work *communityState) bool {
	u, err := url.Parse(binding.PublicURL)
	return binding.ProfileID > 0 && binding.Generation > 0 && binding.Handle == work.Configuration.Handle && err == nil && u.Host != "" && u.User == nil && u.RawQuery == "" && u.Fragment == "" && (u.Scheme == "https" || (p.cfg.PublicHubAllowHTTP && u.Scheme == "http")) && u.Path == "/u/"+binding.Handle
}

func (p *communityPublisher) bindRemote(ctx context.Context, work *communityState) {
	var binding communityBinding
	var err error
	creating := work.Action == "create" || (work.Action == "delete" && work.PendingRecoveryToken == "")
	if creating {
		err = p.requestJSON(ctx, http.MethodPost, "/api/publisher/profiles", "", struct {
			InviteCode     string `json:"inviteCode"`
			Handle         string `json:"handle"`
			PublisherToken string `json:"publisherToken"`
			RecoveryToken  string `json:"recoveryToken"`
		}{work.InviteCode, work.Configuration.Handle, work.PublisherToken, work.RecoveryToken}, &binding)
	} else {
		err = p.requestJSON(ctx, http.MethodPost, "/api/publisher/recover", "", struct {
			Handle           string `json:"handle"`
			RecoveryToken    string `json:"recoveryToken"`
			PublisherToken   string `json:"publisherToken"`
			NewRecoveryToken string `json:"newRecoveryToken"`
		}{work.Configuration.Handle, work.PendingRecoveryToken, work.PublisherToken, work.RecoveryToken}, &binding)
	}
	var rejected *communityRemoteError
	if creating && errors.As(err, &rejected) && (rejected.Code == "handle_unavailable" || rejected.Code == "invalid_invite") {
		// A prior response may have been lost. Never abandon its binding just
		// because a later invitation was rejected: reconcile the durable token.
		var existing communityBinding
		statusErr := p.requestJSON(ctx, http.MethodGet, "/api/publisher/status", work.PublisherToken, nil, &existing)
		if statusErr == nil && p.validBinding(existing, work) {
			binding = existing
			err = nil
		} else {
			var unauthenticated *communityRemoteError
			if work.Action == "create" && errors.As(statusErr, &unauthenticated) && unauthenticated.Status == http.StatusUnauthorized {
				p.rejectCreation(work)
				return
			}
			if statusErr != nil {
				err = statusErr
			}
		}
	}
	if work.Action == "recover" && errors.As(err, &rejected) && rejected.Status == http.StatusUnauthorized && (rejected.Code == "invalid_recovery" || rejected.Code == "unauthorized") {
		var existing communityBinding
		statusErr := p.requestJSON(ctx, http.MethodGet, "/api/publisher/status", work.PublisherToken, nil, &existing)
		if statusErr == nil && p.validBinding(existing, work) {
			binding = existing
			err = nil
		} else {
			var unauthenticated *communityRemoteError
			if errors.As(statusErr, &unauthenticated) && unauthenticated.Status == http.StatusUnauthorized {
				p.rejectRecovery(work)
				return
			}
			if statusErr != nil {
				err = statusErr
			}
		}
	}
	if err == nil && !p.validBinding(binding, work) {
		err = errors.New("community hub returned an invalid ownership binding")
	}
	if err != nil {
		p.fail(work, err)
		return
	}
	p.store.mu.Lock()
	defer p.store.mu.Unlock()
	// A newer Library projection may have superseded the work while the
	// idempotent creation was in flight. Preserve its revision and publish only
	// that current projection, while retaining the confirmed credential binding.
	c := p.store.community
	if c == nil || !c.Armed || c.BindingEpoch != work.BindingEpoch || c.PublisherToken != work.PublisherToken || c.RecoveryToken != work.RecoveryToken || c.PendingRecoveryToken != work.PendingRecoveryToken || c.KeySalt != work.KeySalt || c.Configuration.Handle != work.Configuration.Handle || c.HubURL != work.HubURL || c.HubURL != p.cfg.PublicHubURL || (c.Action != work.Action && c.Action != "delete") {
		return
	}
	previous := cloneCommunity(c)
	c.ProfileID = binding.ProfileID
	c.Generation = binding.Generation
	c.PublicURL = binding.PublicURL
	c.AssetIDs = nil
	c.Prepared = nil
	c.Attempts = 0
	c.NextAttempt = time.Time{}
	c.LastError = ""
	c.InviteCode = ""
	c.CreationRejected = false
	c.RecoveryRejected = false
	c.PendingRecoveryToken = ""
	if c.Action != "delete" {
		c.Action = "snapshot"
		c.State = "pending"
	}
	c.Epoch++
	p.persistWorkerLocked(previous)
}

func (p *communityPublisher) rejectCreation(work *communityState) {
	p.store.mu.Lock()
	defer p.store.mu.Unlock()
	if !p.currentLocked(work) {
		return
	}
	previous := cloneCommunity(p.store.community)
	c := p.store.community
	c.CreationRejected = true
	c.State = "failed"
	c.Attempts = 6
	c.LastError = "The invitation or handle was rejected and no publication binding exists. Choose another handle and activate again, or retry with a corrected invitation."
	p.persistWorkerLocked(previous)
}

func (p *communityPublisher) rejectRecovery(work *communityState) {
	p.store.mu.Lock()
	defer p.store.mu.Unlock()
	if !p.currentLocked(work) {
		return
	}
	previous := cloneCommunity(p.store.community)
	c := p.store.community
	c.RecoveryRejected = true
	c.Armed = false
	c.State = "failed"
	c.Attempts = 6
	c.LastError = "The recovery key was rejected and the generated credentials have no active binding. Preview again and recover with the newest saved recovery key."
	p.persistWorkerLocked(previous)
}

func (p *communityPublisher) publishSnapshot(ctx context.Context, work *communityState) {
	payload := work.Prepared
	if len(payload) == 0 {
		p.store.mu.RLock()
		if !p.currentLocked(work) {
			p.store.mu.RUnlock()
			return
		}
		snapshot, entries, err := communityProjection(work.Configuration, work.KeySalt, p.store.items, p.store.favoriteMediaIDs)
		p.store.mu.RUnlock()
		if err != nil {
			p.fail(work, err)
			return
		}
		snapshot.Generation = work.Generation
		snapshot.Revision = work.Revision
		assetIDs := work.AssetIDs
		if assetIDs == nil {
			assetIDs = map[string]string{}
		}
		if len(work.AvatarData) > 0 {
			id, err := p.uploadAsset(ctx, work, work.AvatarData, work.AvatarContentType, assetIDs)
			if err == nil {
				snapshot.Profile.AvatarAssetID = id
			}
		}
		// Artwork failures use honest fallbacks. Bound total preparation so
		// large/offline catalogs cannot defer title or privacy updates indefinitely.
		coverCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
		p.store.mu.Lock()
		if !p.currentLocked(work) {
			p.store.mu.Unlock()
			cancel()
			return
		}
		p.store.communityCancel = cancel
		p.store.mu.Unlock()
		for index, entry := range entries {
			if coverCtx.Err() != nil {
				break
			}
			if entry.CoverURL == "" {
				continue
			}
			urlKey := "url:" + communityDigest([]byte(entry.CoverURL))
			if id := assetIDs[urlKey]; communityCredentialPattern.MatchString(id) {
				snapshot.Entries[index].CoverAssetID = id
				continue
			}
			data, mime, err := p.images.load(coverCtx, entry.CoverURL)
			if err != nil {
				continue
			}
			id, err := p.uploadAsset(coverCtx, work, data, mime, assetIDs)
			if err != nil {
				continue
			}
			snapshot.Entries[index].CoverAssetID = id
			assetIDs[urlKey] = id
		}
		cancelled := errors.Is(coverCtx.Err(), context.Canceled)
		cancel()
		if cancelled {
			return
		}
		payload, err = json.Marshal(snapshot)
		if err != nil || len(payload) > 8<<20 {
			p.fail(work, errors.New("public snapshot exceeds supported size"))
			return
		}
		p.store.mu.Lock()
		if !p.currentLocked(work) {
			p.store.mu.Unlock()
			return
		}
		previous := cloneCommunity(p.store.community)
		p.store.community.Prepared = payload
		if len(assetIDs) > 10000 {
			assetIDs = nil
		}
		p.store.community.AssetIDs = assetIDs
		saved := p.persistWorkerLocked(previous)
		p.store.mu.Unlock()
		if !saved {
			return
		}
	}
	p.store.mu.RLock()
	current := p.currentLocked(work)
	p.store.mu.RUnlock()
	if !current {
		return
	}
	var receipt struct {
		Revision    int64  `json:"revision"`
		PublishedAt string `json:"publishedAt"`
	}
	err := p.request(ctx, http.MethodPut, "/api/publisher/snapshot", work.PublisherToken, payload, "application/json", &receipt)
	if err == nil {
		_, dateErr := time.Parse(time.RFC3339Nano, receipt.PublishedAt)
		if receipt.Revision != work.Revision || dateErr != nil {
			err = errors.New("community hub returned an invalid publication acknowledgement")
		}
	}
	if err != nil {
		p.fail(work, err)
		return
	}
	p.store.mu.Lock()
	defer p.store.mu.Unlock()
	if !p.currentLocked(work) {
		return
	}
	previous := cloneCommunity(p.store.community)
	c := p.store.community
	c.Action = ""
	c.State = "published"
	c.LastPublishedAt = receipt.PublishedAt
	c.LastError = ""
	c.Attempts = 0
	c.NextAttempt = time.Time{}
	c.Prepared = nil
	p.persistWorkerLocked(previous)
}

func (p *communityPublisher) uploadAsset(ctx context.Context, work *communityState, data []byte, mime string, cache map[string]string) (string, error) {
	key := communityDigest(data)
	if id := cache[key]; communityCredentialPattern.MatchString(id) {
		return id, nil
	}
	var receipt struct {
		AssetID string `json:"assetId"`
	}
	if err := p.request(ctx, http.MethodPost, "/api/publisher/assets", work.PublisherToken, data, mime, &receipt); err != nil {
		return "", err
	}
	if !communityCredentialPattern.MatchString(receipt.AssetID) {
		return "", errors.New("community hub returned an invalid asset acknowledgement")
	}
	cache[key] = receipt.AssetID
	return receipt.AssetID, nil
}

func (p *communityPublisher) fail(work *communityState, err error) {
	p.store.mu.Lock()
	defer p.store.mu.Unlock()
	if !p.currentLocked(work) {
		return
	}
	previous := cloneCommunity(p.store.community)
	c := p.store.community
	c.Attempts++
	c.State = "failed"
	c.LastError = "Community hub unavailable or returned an invalid response. Retry when it is available; your Library is unaffected."
	var remote *communityRemoteError
	if errors.As(err, &remote) {
		switch {
		case remote.Status == http.StatusTooManyRequests:
			c.LastError = "The community hub is busy. Publication will retry with a bounded delay."
		case work.Action == "create" && (remote.Status == 400 || remote.Status == 401 || remote.Status == 403 || remote.Status == 409 || remote.Status == 422):
			c.LastError = "The invitation or handle was rejected. Check the invitation and retry; a taken handle cannot be claimed."
			c.Attempts = 6
		case remote.Status == 401 || remote.Status == 403 || remote.Status == 410:
			c.State = "blocked"
			c.LastError = "Publication authority is unavailable or the profile is moderated. Recovery cannot bypass suspension; contact the hub operator."
		case remote.Status == 409:
			c.LastError = "The hub rejected a stale ownership generation or revision. Preview and explicitly recover before publishing again."
			c.Attempts = 6
		case remote.Status == 400 || remote.Status == 413 || remote.Status == 422:
			c.LastError = "The hub rejected the public snapshot. Review the selected content and preview it again."
			c.Attempts = 6
		}
	}
	if work.Action == "delete" && c.State != "blocked" {
		c.LastError = "Remote removal is not confirmed. Retry; the last public profile may still be visible."
	}
	c.NextAttempt = time.Now().Add(time.Duration(1<<min(c.Attempts, 6)) * 5 * time.Second)
	p.persistWorkerLocked(previous)
}

func (p *communityPublisher) refreshRemoteStatus(ctx context.Context, work *communityState) {
	if work.PublisherToken == "" || work.ProfileID == 0 {
		return
	}
	var status communityBinding
	if err := p.requestJSON(ctx, http.MethodGet, "/api/publisher/status", work.PublisherToken, nil, &status); err != nil {
		var remote *communityRemoteError
		if !errors.As(err, &remote) || (remote.Status != 401 && remote.Status != 403 && remote.Status != 410) {
			return
		}
		status.State = "suspended"
	}
	p.store.mu.Lock()
	defer p.store.mu.Unlock()
	if !p.currentLocked(work) {
		return
	}
	if status.State != "suspended" && status.State != "removed" && (status.Generation == work.Generation && status.Handle == work.Configuration.Handle) {
		return
	}
	previous := cloneCommunity(p.store.community)
	p.store.community.State = "blocked"
	p.store.community.LastError = "The public profile is removed, suspended or no longer bound to this installation. Explicit recovery or hub operator assistance is required."
	p.persistWorkerLocked(previous)
}
