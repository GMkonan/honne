package main

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

type communityReceipt struct {
	Configuration communityConfiguration
	Salt          string
	Hash          string
	BaseEpoch     int64
	Expires       time.Time
}

type communityPublisher struct {
	store       *store
	cfg         config
	client      *http.Client
	images      *communityImageLoader
	mu          sync.Mutex
	receipts    map[string]communityReceipt
	previewSalt string
	lastStatus  time.Time
}

type communityStatus struct {
	Available         bool                   `json:"available"`
	HubURL            string                 `json:"hubUrl"`
	State             string                 `json:"state"`
	PendingAction     string                 `json:"pendingAction"`
	Configuration     communityConfiguration `json:"configuration"`
	PublicURL         string                 `json:"publicUrl"`
	LastPublishedAt   string                 `json:"lastPublishedAt"`
	LastError         string                 `json:"lastError"`
	RecoveryAvailable bool                   `json:"recoveryAvailable"`
	HandleLocked      bool                   `json:"handleLocked"`
	AvatarURL         string                 `json:"avatarUrl"`
}

func validateCommunityHubURL(raw string, allowHTTP bool) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", nil
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.Opaque != "" || (u.Scheme != "https" && !(allowHTTP && u.Scheme == "http")) || (u.Path != "" && u.Path != "/") {
		return "", errors.New("PUBLIC_HUB_URL must be an HTTPS origin without credentials, path, query or fragment; local HTTP requires PUBLIC_HUB_ALLOW_HTTP=true")
	}
	return strings.TrimRight(u.String(), "/"), nil
}

func communityPreviewCoverURL(item Media) string {
	raw := item.CoverURL
	if item.ProviderID == "" || len(raw) > 2048 {
		return ""
	}
	u, err := communityImageURL(raw)
	if err != nil {
		return ""
	}
	host := strings.ToLower(u.Hostname())
	switch item.Provider {
	case "anilist":
		if host != "s4.anilist.co" {
			return ""
		}
	case "kitsu":
		if host != "media.kitsu.app" && host != "media.kitsu.io" {
			return ""
		}
	case "tmdb":
		if host != "image.tmdb.org" {
			return ""
		}
	default:
		return ""
	}
	return u.String()
}

func newCommunityPublisher(cfg config, s *store) *communityPublisher {
	salt, _ := communityRandomToken()
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	return &communityPublisher{store: s, cfg: cfg, client: &http.Client{Transport: transport, Timeout: 20 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return errors.New("hub redirects are not allowed") }}, images: newCommunityImageLoader(), receipts: map[string]communityReceipt{}, previewSalt: salt}
}

func (p *communityPublisher) register(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/public-profile", p.statusHandler)
	mux.HandleFunc("POST /api/public-profile/preview", p.previewHandler)
	mux.HandleFunc("POST /api/public-profile/activate", p.activateHandler)
	mux.HandleFunc("PUT /api/public-profile", p.updateHandler)
	mux.HandleFunc("POST /api/public-profile/retry", p.retryHandler)
	mux.HandleFunc("POST /api/public-profile/recover", p.recoverHandler)
	mux.HandleFunc("POST /api/public-profile/recovery-key", p.recoveryHandler)
	mux.HandleFunc("DELETE /api/public-profile", p.deleteHandler)
	mux.HandleFunc("GET /api/public-profile/avatar", p.avatarHandler)
	mux.HandleFunc("PUT /api/public-profile/avatar", p.updateAvatarHandler)
	mux.HandleFunc("DELETE /api/public-profile/avatar", p.deleteAvatarHandler)
}

func (p *communityPublisher) statusLocked() communityStatus {
	response := communityStatus{Available: p.cfg.PublicHubURL != "", HubURL: p.cfg.PublicHubURL, State: "disabled", Configuration: defaultCommunityConfiguration()}
	c := p.store.community
	if c == nil {
		return response
	}
	response.State = c.State
	if response.State == "" {
		response.State = "disabled"
	}
	response.Configuration = c.Configuration
	response.Configuration.SelectedMediaIDs = append([]int{}, c.Configuration.SelectedMediaIDs...)
	response.PublicURL = c.PublicURL
	response.LastPublishedAt = c.LastPublishedAt
	response.LastError = c.LastError
	response.PendingAction = c.Action
	response.RecoveryAvailable = c.RecoveryToken != "" && c.PendingRecoveryToken == "" && !c.CreationRejected
	response.HandleLocked = communityHandleLocked(c)
	if len(c.AvatarData) > 0 {
		response.AvatarURL = "/api/public-profile/avatar?v=" + imageRevision(c.AvatarData)
	}
	if c.HubURL != "" && c.HubURL != p.cfg.PublicHubURL && c.Armed {
		response.State = "paused"
		response.LastError = "Hub configuration changed. Restore the original hub configuration to reconcile or remove its ownership binding."
	}
	return response
}

func (p *communityPublisher) statusHandler(w http.ResponseWriter, r *http.Request) {
	p.store.mu.RLock()
	status := p.statusLocked()
	p.store.mu.RUnlock()
	writeJSON(w, http.StatusOK, status)
}

func (p *communityPublisher) mutationAllowed(w http.ResponseWriter, r *http.Request) bool {
	if r.Header.Get("X-Honne-Public-Profile") != "1" || r.Header.Get("Sec-Fetch-Site") == "cross-site" {
		writeError(w, http.StatusForbidden, "same-origin public-profile confirmation is required")
		return false
	}
	if origin := r.Header.Get("Origin"); origin != "" {
		scheme := "http"
		if r.TLS != nil {
			scheme = "https"
		}
		u, err := url.Parse(origin)
		if origin != p.cfg.AllowedOrigin && (err != nil || u.User != nil || u.Host != r.Host || u.Scheme != scheme || u.Path != "" || u.RawQuery != "" || u.Fragment != "") {
			writeError(w, http.StatusForbidden, "cross-origin public-profile requests are not allowed")
			return false
		}
	}
	if r.Method == http.MethodDelete {
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1))
		if err != nil || len(body) != 0 {
			writeError(w, http.StatusBadRequest, "DELETE requests must have an empty body")
			return false
		}
	}
	return true
}

func communityDecode(w http.ResponseWriter, r *http.Request, target any) bool {
	contentType, _, _ := strings.Cut(r.Header.Get("Content-Type"), ";")
	if strings.TrimSpace(contentType) != "application/json" {
		writeError(w, http.StatusUnsupportedMediaType, "application/json is required")
		return false
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	decoder.DisallowUnknownFields()
	if decoder.Decode(target) != nil {
		writeError(w, http.StatusBadRequest, "invalid public-profile request")
		return false
	}
	var extra any
	if decoder.Decode(&extra) != io.EOF {
		writeError(w, http.StatusBadRequest, "invalid public-profile request")
		return false
	}
	return true
}

func (p *communityPublisher) configured(w http.ResponseWriter) bool {
	if p.cfg.PublicHubURL == "" {
		writeError(w, http.StatusServiceUnavailable, "the community hub is not configured by this instance operator")
		return false
	}
	return true
}

func (p *communityPublisher) previewHandler(w http.ResponseWriter, r *http.Request) {
	if !p.mutationAllowed(w, r) || !p.configured(w) {
		return
	}
	var configuration communityConfiguration
	if !communityDecode(w, r, &configuration) {
		return
	}
	p.store.mu.RLock()
	configuration, err := normalizeCommunityConfiguration(configuration, p.store.items)
	if err != nil {
		p.store.mu.RUnlock()
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	salt := p.previewSalt
	var avatar []byte
	avatarURL := ""
	baseEpoch := int64(0)
	if c := p.store.community; c != nil {
		baseEpoch = c.Epoch
		if communityHandleLocked(c) && c.Configuration.Handle != configuration.Handle {
			p.store.mu.RUnlock()
			writeError(w, http.StatusConflict, "the public handle is immutable; recover the existing handle")
			return
		}
		if c.KeySalt != "" && c.Configuration.Handle == configuration.Handle {
			salt = c.KeySalt
		}
		avatar = c.AvatarData
		if len(avatar) > 0 {
			avatarURL = "/api/public-profile/avatar?v=" + imageRevision(avatar)
		}
	}
	if salt == "" {
		p.store.mu.RUnlock()
		writeError(w, http.StatusInternalServerError, "could not prepare secure preview")
		return
	}
	snapshot, entries, err := communityProjection(configuration, salt, p.store.items, p.store.favoriteMediaIDs)
	if err != nil {
		p.store.mu.RUnlock()
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	hash, err := communityProjectionHash(configuration, salt, p.store.items, p.store.favoriteMediaIDs, avatar)
	p.store.mu.RUnlock()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not prepare preview")
		return
	}
	token, err := communityRandomToken()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not prepare secure preview")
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
		writeError(w, http.StatusTooManyRequests, "too many previews; wait a few minutes")
		return
	}
	p.receipts[token] = communityReceipt{Configuration: configuration, Salt: salt, Hash: hash, BaseEpoch: baseEpoch, Expires: time.Now().Add(5 * time.Minute)}
	p.mu.Unlock()
	writeJSON(w, http.StatusOK, struct {
		PreviewToken  string                  `json:"previewToken"`
		Configuration communityConfiguration  `json:"configuration"`
		Entries       []communityPreviewEntry `json:"entries"`
		EntryCount    int                     `json:"entryCount"`
		FavoriteCount int                     `json:"favoriteCount"`
		AvatarURL     string                  `json:"avatarUrl"`
	}{token, configuration, entries, len(entries), len(snapshot.FavoriteKeys), avatarURL})
}

func (p *communityPublisher) receiptLocked(token string) (communityReceipt, error) {
	p.mu.Lock()
	receipt, ok := p.receipts[token]
	p.mu.Unlock()
	if !ok || time.Now().After(receipt.Expires) {
		return receipt, errors.New("preview expired; preview the current public data again")
	}
	var avatar []byte
	baseEpoch := int64(0)
	if c := p.store.community; c != nil {
		avatar = c.AvatarData
		baseEpoch = c.Epoch
	}
	if receipt.BaseEpoch != baseEpoch {
		return receipt, errors.New("publication policy changed; preview the current selection again")
	}
	hash, err := communityProjectionHash(receipt.Configuration, receipt.Salt, p.store.items, p.store.favoriteMediaIDs, avatar)
	if err != nil || subtle.ConstantTimeCompare([]byte(hash), []byte(receipt.Hash)) != 1 {
		return receipt, errors.New("public data changed; preview the current selection again")
	}
	if c := p.store.community; communityHandleLocked(c) && c.Configuration.Handle != receipt.Configuration.Handle {
		return receipt, errors.New("the public handle is immutable")
	}
	return receipt, nil
}

func (p *communityPublisher) saveLocked(w http.ResponseWriter, previous *communityState, statusCode int) {
	if err := p.store.persistLocked(); err != nil {
		p.store.community = previous
		p.store.mu.Unlock()
		writeError(w, http.StatusInternalServerError, "could not save public-profile change")
		return
	}
	if p.store.communityCancel != nil {
		p.store.communityCancel()
	}
	p.mu.Lock()
	clear(p.receipts)
	p.mu.Unlock()
	status := p.statusLocked()
	p.store.mu.Unlock()
	writeJSON(w, statusCode, status)
}

func (p *communityPublisher) activateHandler(w http.ResponseWriter, r *http.Request) {
	if !p.mutationAllowed(w, r) || !p.configured(w) {
		return
	}
	var input struct {
		PreviewToken string `json:"previewToken"`
		InviteCode   string `json:"inviteCode"`
	}
	if !communityDecode(w, r, &input) {
		return
	}
	if len(input.InviteCode) > 256 {
		writeError(w, http.StatusUnprocessableEntity, "invitation code is too long")
		return
	}
	p.store.mu.Lock()
	receipt, err := p.receiptLocked(input.PreviewToken)
	if err != nil {
		p.store.mu.Unlock()
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	previous := cloneCommunity(p.store.community)
	if communityPendingBinding(previous) == "create" && previous.Action != "delete" && !previous.Armed {
		if previous.HubURL != p.cfg.PublicHubURL || previous.KeySalt != receipt.Salt {
			p.store.mu.Unlock()
			writeError(w, http.StatusConflict, "restore the original hub configuration before reconciling the pending creation")
			return
		}
		if previous.InviteCode == "" && strings.TrimSpace(input.InviteCode) == "" {
			p.store.mu.Unlock()
			writeError(w, http.StatusUnprocessableEntity, "the original invitation code is needed to reconcile this pending creation")
			return
		}
		c := p.store.community
		c.Configuration = receipt.Configuration
		c.Armed = true
		c.Action = "create"
		c.State = "pending"
		c.BindingEpoch++
		c.Epoch++
		c.Attempts = 0
		c.NextAttempt = time.Time{}
		c.LastError = ""
		if c.InviteCode == "" {
			c.InviteCode = strings.TrimSpace(input.InviteCode)
		}
		p.saveLocked(w, previous, http.StatusAccepted)
		return
	}
	if communityHandleLocked(previous) {
		p.store.mu.Unlock()
		writeError(w, http.StatusConflict, "publication already has an ownership binding; use retry or recover")
		return
	}
	if strings.TrimSpace(input.InviteCode) == "" {
		p.store.mu.Unlock()
		writeError(w, http.StatusUnprocessableEntity, "an invitation code is required")
		return
	}
	publisher, err := communityRandomToken()
	if err != nil {
		p.store.mu.Unlock()
		writeError(w, 500, "could not generate publication credential")
		return
	}
	recovery, err := communityRandomToken()
	if err != nil {
		p.store.mu.Unlock()
		writeError(w, 500, "could not generate recovery credential")
		return
	}
	state := &communityState{Configuration: receipt.Configuration, HubURL: p.cfg.PublicHubURL, Armed: true, State: "pending", PublisherToken: publisher, RecoveryToken: recovery, KeySalt: receipt.Salt, InviteCode: strings.TrimSpace(input.InviteCode), Action: "create"}
	if previous != nil {
		state.AvatarData = previous.AvatarData
		state.AvatarContentType = previous.AvatarContentType
		state.Epoch = previous.Epoch + 1
		state.BindingEpoch = previous.BindingEpoch + 1
	}
	p.store.community = state
	p.saveLocked(w, previous, http.StatusAccepted)
}

func (p *communityPublisher) updateHandler(w http.ResponseWriter, r *http.Request) {
	if !p.mutationAllowed(w, r) || !p.configured(w) {
		return
	}
	var input struct {
		PreviewToken string `json:"previewToken"`
	}
	if !communityDecode(w, r, &input) {
		return
	}
	p.store.mu.Lock()
	receipt, err := p.receiptLocked(input.PreviewToken)
	if err != nil {
		p.store.mu.Unlock()
		writeError(w, 409, err.Error())
		return
	}
	c := p.store.community
	if c == nil || !c.Armed || c.State == "blocked" || c.CreationRejected || c.Action == "delete" || c.HubURL != p.cfg.PublicHubURL {
		p.store.mu.Unlock()
		writeError(w, 409, "activate or explicitly recover before changing publication")
		return
	}
	previous := cloneCommunity(c)
	c.Configuration = receipt.Configuration
	p.saveLocked(w, previous, http.StatusOK)
}

func (p *communityPublisher) retryHandler(w http.ResponseWriter, r *http.Request) {
	if !p.mutationAllowed(w, r) || !p.configured(w) {
		return
	}
	var input struct {
		InviteCode string `json:"inviteCode,omitempty"`
	}
	if !communityDecode(w, r, &input) {
		return
	}
	if len(input.InviteCode) > 256 {
		writeError(w, 422, "invitation code is too long")
		return
	}
	p.store.mu.Lock()
	c := p.store.community
	if c == nil || c.Action == "" || !c.Armed || c.State == "blocked" || c.HubURL != p.cfg.PublicHubURL {
		p.store.mu.Unlock()
		writeError(w, 409, "no retryable publication; paused profiles require explicit recovery")
		return
	}
	previous := cloneCommunity(c)
	if (c.Action == "create" || (c.Action == "delete" && c.ProfileID == 0 && c.PendingRecoveryToken == "")) && strings.TrimSpace(input.InviteCode) != "" {
		c.InviteCode = strings.TrimSpace(input.InviteCode)
	}
	c.CreationRejected = false
	c.Attempts = 0
	c.NextAttempt = time.Time{}
	c.LastError = ""
	c.Epoch++
	if c.Action == "delete" {
		c.State = "removing"
	} else {
		c.State = "pending"
	}
	p.saveLocked(w, previous, http.StatusOK)
}

func (p *communityPublisher) recoverHandler(w http.ResponseWriter, r *http.Request) {
	if !p.mutationAllowed(w, r) || !p.configured(w) {
		return
	}
	var input struct {
		PreviewToken string `json:"previewToken"`
		RecoveryKey  string `json:"recoveryKey"`
	}
	if !communityDecode(w, r, &input) {
		return
	}
	input.RecoveryKey = strings.TrimSpace(input.RecoveryKey)
	if !communityCredentialPattern.MatchString(input.RecoveryKey) {
		writeError(w, 422, "enter the 64-character recovery key")
		return
	}
	p.store.mu.Lock()
	receipt, err := p.receiptLocked(input.PreviewToken)
	if err != nil {
		p.store.mu.Unlock()
		writeError(w, 409, err.Error())
		return
	}
	previous := cloneCommunity(p.store.community)
	if previous != nil && previous.Action == "delete" {
		p.store.mu.Unlock()
		writeError(w, http.StatusConflict, "remote removal is unresolved; confirm removal again or retry it before recovering")
		return
	}
	if communityHandleLocked(previous) && previous.HubURL != p.cfg.PublicHubURL {
		p.store.mu.Unlock()
		writeError(w, http.StatusConflict, "restore the original hub configuration and reconcile or remove its ownership binding before recovering")
		return
	}
	switch communityPendingBinding(previous) {
	case "create":
		p.store.mu.Unlock()
		writeError(w, http.StatusConflict, "creation is unresolved; retry it, or after a restore preview and activate the existing handle with the same credentials")
		return
	case "recover":
		if previous.Armed && previous.State != "blocked" {
			p.store.mu.Unlock()
			writeError(w, http.StatusConflict, "recovery is unresolved; retry the existing recovery instead of replacing its credentials")
			return
		}
		if previous.KeySalt != receipt.Salt || subtle.ConstantTimeCompare([]byte(previous.PendingRecoveryToken), []byte(input.RecoveryKey)) != 1 {
			p.store.mu.Unlock()
			writeError(w, http.StatusConflict, "recovery is unresolved; preview the existing handle and confirm using the original recovery key to replay the same credentials")
			return
		}
		c := p.store.community
		c.Configuration = receipt.Configuration
		c.Armed = true
		c.Action = "recover"
		c.State = "pending"
		c.BindingEpoch++
		c.Epoch++
		c.Attempts = 0
		c.NextAttempt = time.Time{}
		c.LastError = ""
		p.saveLocked(w, previous, http.StatusAccepted)
		return
	}
	token, err := communityRandomToken()
	if err != nil {
		p.store.mu.Unlock()
		writeError(w, 500, "could not generate publication credential")
		return
	}
	newRecovery, err := communityRandomToken()
	if err != nil {
		p.store.mu.Unlock()
		writeError(w, 500, "could not generate recovery credential")
		return
	}
	c := &communityState{Configuration: receipt.Configuration, HubURL: p.cfg.PublicHubURL, Armed: true, State: "pending", PublisherToken: token, RecoveryToken: newRecovery, PendingRecoveryToken: input.RecoveryKey, KeySalt: receipt.Salt, Action: "recover"}
	if previous != nil {
		c.Epoch = previous.Epoch + 1
		c.BindingEpoch = previous.BindingEpoch + 1
		c.Revision = previous.Revision
		c.AvatarData = previous.AvatarData
		c.AvatarContentType = previous.AvatarContentType
	}
	p.store.community = c
	p.saveLocked(w, previous, http.StatusAccepted)
}

func (p *communityPublisher) recoveryHandler(w http.ResponseWriter, r *http.Request) {
	if !p.mutationAllowed(w, r) {
		return
	}
	var input struct{}
	if !communityDecode(w, r, &input) {
		return
	}
	p.store.mu.RLock()
	key := ""
	if c := p.store.community; c != nil && c.PendingRecoveryToken == "" && !c.CreationRejected {
		key = c.RecoveryToken
	}
	p.store.mu.RUnlock()
	if key == "" {
		writeError(w, 404, "no recovery key is available")
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="honne-community-recovery-key.txt"`)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	_, _ = io.WriteString(w, key+"\n")
}

func (p *communityPublisher) deleteHandler(w http.ResponseWriter, r *http.Request) {
	if !p.mutationAllowed(w, r) || !p.configured(w) {
		return
	}
	p.store.mu.Lock()
	c := p.store.community
	if c == nil || c.PublisherToken == "" || c.State == "removed" || c.HubURL != p.cfg.PublicHubURL {
		p.store.mu.Unlock()
		writeError(w, 409, "no matching publication binding is available for removal")
		return
	}
	previous := cloneCommunity(c)
	c.Armed = true
	c.Action = "delete"
	c.CreationRejected = false
	c.State = "removing"
	c.Epoch++
	c.BindingEpoch++
	c.Attempts = 0
	c.NextAttempt = time.Time{}
	c.LastError = ""
	c.Prepared = nil
	p.saveLocked(w, previous, http.StatusAccepted)
}

func (p *communityPublisher) avatarHandler(w http.ResponseWriter, r *http.Request) {
	p.store.mu.RLock()
	var data []byte
	contentType := ""
	if c := p.store.community; c != nil {
		data = append([]byte{}, c.AvatarData...)
		contentType = c.AvatarContentType
	}
	p.store.mu.RUnlock()
	if len(data) == 0 {
		writeError(w, 404, "no public avatar is selected")
		return
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	_, _ = w.Write(data)
}

func (p *communityPublisher) updateAvatarHandler(w http.ResponseWriter, r *http.Request) {
	if !p.mutationAllowed(w, r) || !p.configured(w) {
		return
	}
	contentType, _, _ := strings.Cut(r.Header.Get("Content-Type"), ";")
	if contentType != "image/png" && contentType != "image/jpeg" && contentType != "image/gif" {
		writeError(w, 415, "public avatar must be PNG, JPEG or GIF")
		return
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, (2<<20)+1))
	if err != nil || len(raw) > 2<<20 {
		writeError(w, 413, "public avatar must be no larger than 2 MiB")
		return
	}
	if http.DetectContentType(raw) != contentType {
		writeError(w, 422, "avatar contents do not match its type")
		return
	}
	data, normalizedType, err := normalizeCommunityImage(raw)
	if err != nil {
		writeError(w, 422, "public avatar is invalid or exceeds image limits")
		return
	}
	p.store.mu.Lock()
	previous := cloneCommunity(p.store.community)
	if p.store.community == nil {
		p.store.community = &communityState{Configuration: defaultCommunityConfiguration(), State: "disabled"}
	}
	p.store.community.AvatarData = data
	p.store.community.AvatarContentType = normalizedType
	p.saveLocked(w, previous, http.StatusOK)
}

func (p *communityPublisher) deleteAvatarHandler(w http.ResponseWriter, r *http.Request) {
	if !p.mutationAllowed(w, r) {
		return
	}
	p.store.mu.Lock()
	previous := cloneCommunity(p.store.community)
	if p.store.community != nil {
		p.store.community.AvatarData = nil
		p.store.community.AvatarContentType = ""
	}
	p.saveLocked(w, previous, http.StatusOK)
}
