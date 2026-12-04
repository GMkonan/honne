package main

import (
	"bytes"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"image"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const communityMaxEntries = 5000

var communityHandlePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{1,30}[a-z0-9]$`)
var communityCredentialPattern = regexp.MustCompile(`^[a-f0-9]{64}$`)

type communityConfiguration struct {
	Handle           string `json:"handle"`
	DisplayName      string `json:"displayName"`
	Bio              string `json:"bio"`
	Scope            string `json:"scope"`
	SelectedMediaIDs []int  `json:"selectedMediaIds"`
	ShareStatus      bool   `json:"shareStatus"`
	ShareRating      bool   `json:"shareRating"`
	ShareFavorites   bool   `json:"shareFavorites"`
}

type communityState struct {
	Configuration        communityConfiguration `json:"configuration"`
	HubURL               string                 `json:"hubUrl"`
	Armed                bool                   `json:"armed"`
	State                string                 `json:"state"`
	CreationRejected     bool                   `json:"creationRejected,omitempty"`
	RecoveryRejected     bool                   `json:"recoveryRejected,omitempty"`
	PublisherToken       string                 `json:"publisherToken,omitempty"`
	RecoveryToken        string                 `json:"recoveryToken,omitempty"`
	PendingRecoveryToken string                 `json:"pendingRecoveryToken,omitempty"`
	KeySalt              string                 `json:"keySalt,omitempty"`
	InviteCode           string                 `json:"inviteCode,omitempty"`
	ProfileID            int64                  `json:"profileId,omitempty"`
	Generation           int64                  `json:"generation,omitempty"`
	Revision             int64                  `json:"revision,omitempty"`
	Epoch                int64                  `json:"epoch,omitempty"`
	BindingEpoch         int64                  `json:"bindingEpoch,omitempty"`
	Action               string                 `json:"action,omitempty"`
	DesiredHash          string                 `json:"desiredHash,omitempty"`
	Prepared             []byte                 `json:"prepared,omitempty"`
	Attempts             int                    `json:"attempts,omitempty"`
	NextAttempt          time.Time              `json:"nextAttempt,omitempty"`
	LastPublishedAt      string                 `json:"lastPublishedAt,omitempty"`
	LastError            string                 `json:"lastError,omitempty"`
	PublicURL            string                 `json:"publicUrl,omitempty"`
	AvatarData           []byte                 `json:"avatarData,omitempty"`
	AvatarContentType    string                 `json:"avatarContentType,omitempty"`
	AssetIDs             map[string]string      `json:"assetIds,omitempty"`
}

type communityProfile struct {
	DisplayName   string `json:"displayName"`
	Bio           string `json:"bio"`
	AvatarAssetID string `json:"avatarAssetId,omitempty"`
}

type communityOptions struct {
	ShareStatus    bool `json:"shareStatus"`
	ShareRating    bool `json:"shareRating"`
	ShareFavorites bool `json:"shareFavorites"`
}

type communityEntry struct {
	Key          string `json:"key"`
	Title        string `json:"title"`
	Type         string `json:"type"`
	CoverAssetID string `json:"coverAssetId,omitempty"`
	Status       string `json:"status,omitempty"`
	Rating       int    `json:"rating,omitempty"`
}

type communitySnapshot struct {
	SchemaVersion int              `json:"schemaVersion"`
	Generation    int64            `json:"generation"`
	Revision      int64            `json:"revision"`
	Profile       communityProfile `json:"profile"`
	Options       communityOptions `json:"options"`
	Entries       []communityEntry `json:"entries"`
	FavoriteKeys  []string         `json:"favoriteKeys"`
}

type communityPreviewEntry struct {
	Key      string `json:"key"`
	Title    string `json:"title"`
	Type     string `json:"type"`
	CoverURL string `json:"coverUrl"`
	Status   string `json:"status,omitempty"`
	Rating   int    `json:"rating,omitempty"`
	Favorite bool   `json:"favorite"`
}

func defaultCommunityConfiguration() communityConfiguration {
	return communityConfiguration{Scope: "selected", SelectedMediaIDs: []int{}}
}

func cloneCommunity(state *communityState) *communityState {
	if state == nil {
		return nil
	}
	copy := *state
	copy.Configuration.SelectedMediaIDs = slices.Clone(state.Configuration.SelectedMediaIDs)
	copy.AvatarData = slices.Clone(state.AvatarData)
	copy.Prepared = slices.Clone(state.Prepared)
	if state.AssetIDs != nil {
		copy.AssetIDs = make(map[string]string, len(state.AssetIDs))
		for key, value := range state.AssetIDs {
			copy.AssetIDs[key] = value
		}
	}
	return &copy
}

func portableCommunitySnapshot(snapshot persistedStore) persistedStore {
	snapshot = portableListSharingSnapshot(snapshot)
	if snapshot.Community == nil {
		return snapshot
	}
	// The HMAC salt is non-authorizing mapping metadata, not a hub credential.
	state := &communityState{Configuration: snapshot.Community.Configuration, State: "paused", KeySalt: snapshot.Community.KeySalt}
	state.Configuration.SelectedMediaIDs = slices.Clone(state.Configuration.SelectedMediaIDs)
	state.AvatarData = slices.Clone(snapshot.Community.AvatarData)
	state.AvatarContentType = snapshot.Community.AvatarContentType
	snapshot.Community = state
	return snapshot
}

func validateCommunityState(state *communityState, items []Media) error {
	if state == nil {
		return nil
	}
	if state.Configuration.SelectedMediaIDs == nil {
		state.Configuration.SelectedMediaIDs = []int{}
	}
	if state.Configuration.Scope == "" {
		state.Configuration.Scope = "selected"
	}
	if len(state.Configuration.SelectedMediaIDs) > communityMaxEntries || len(state.AvatarData) > 2<<20 || len(state.Prepared) > 8<<20 {
		return errors.New("invalid community state size")
	}
	for _, token := range []string{state.PublisherToken, state.RecoveryToken, state.PendingRecoveryToken, state.KeySalt} {
		if token != "" && !communityCredentialPattern.MatchString(token) {
			return errors.New("invalid community credential state")
		}
	}
	if state.Epoch < 0 || state.BindingEpoch < 0 || state.Revision < 0 || state.Generation < 0 || state.ProfileID < 0 || state.Attempts < 0 || state.Attempts > 6 {
		return errors.New("invalid community counters")
	}
	if state.State == "" {
		state.State = "disabled"
	}
	if !slices.Contains([]string{"disabled", "pending", "publishing", "published", "failed", "removing", "removed", "paused", "blocked"}, state.State) {
		return errors.New("invalid community publication state")
	}
	if state.Configuration.Scope != "selected" && state.Configuration.Scope != "all" {
		return errors.New("invalid community scope")
	}
	if state.Configuration.Handle != "" {
		configuration, err := normalizeCommunityConfiguration(state.Configuration, items)
		if err != nil {
			return errors.New("invalid community configuration")
		}
		state.Configuration = configuration
	} else if state.Armed {
		return errors.New("armed community profile has no handle")
	}
	if state.Armed && (state.PublisherToken == "" || state.RecoveryToken == "" || state.KeySalt == "" || state.HubURL == "") {
		return errors.New("incomplete community credential binding")
	}
	if state.PublisherToken != "" && (state.RecoveryToken == "" || state.KeySalt == "" || state.HubURL == "") {
		return errors.New("incomplete community credential binding")
	}
	if state.PublisherToken == "" && (state.RecoveryToken != "" || state.PendingRecoveryToken != "") {
		return errors.New("incomplete community credential binding")
	}
	if state.Action != "" && state.Action != "create" && state.Action != "recover" && state.Action != "snapshot" && state.Action != "delete" {
		return errors.New("invalid community action")
	}
	if state.Action == "recover" && state.PendingRecoveryToken == "" {
		return errors.New("pending recovery proof is missing")
	}
	if (state.AvatarContentType == "") != (len(state.AvatarData) == 0) {
		return errors.New("invalid community avatar")
	}
	if len(state.AvatarData) > 0 {
		if (state.AvatarContentType != "image/png" && state.AvatarContentType != "image/jpeg") || http.DetectContentType(state.AvatarData) != state.AvatarContentType {
			return errors.New("invalid normalized community avatar type")
		}
		config, _, err := image.DecodeConfig(bytes.NewReader(state.AvatarData))
		if err != nil || config.Width < 1 || config.Height < 1 || config.Width > 4096 || config.Height > 4096 || int64(config.Width)*int64(config.Height) > 4_000_000 {
			return errors.New("invalid community avatar dimensions")
		}
	}
	return nil
}

func normalizeCommunityConfiguration(c communityConfiguration, items []Media) (communityConfiguration, error) {
	c.Handle = strings.ToLower(strings.TrimSpace(c.Handle))
	c.DisplayName = strings.TrimSpace(c.DisplayName)
	c.Bio = strings.TrimSpace(c.Bio)
	if !communityHandlePattern.MatchString(c.Handle) || slices.Contains([]string{"api", "admin", "assets", "u", "health"}, c.Handle) {
		return c, errors.New("handle must contain 3–32 lowercase letters, numbers, underscores or hyphens")
	}
	if !utf8.ValidString(c.DisplayName) || utf8.RuneCountInString(c.DisplayName) < 1 || utf8.RuneCountInString(c.DisplayName) > 80 || !utf8.ValidString(c.Bio) || utf8.RuneCountInString(c.Bio) > 500 {
		return c, errors.New("public name must contain 1–80 characters and bio at most 500")
	}
	if c.Scope != "all" && c.Scope != "selected" {
		return c, errors.New("choose all or selected publication scope")
	}
	if c.SelectedMediaIDs == nil {
		c.SelectedMediaIDs = []int{}
	}
	if len(c.SelectedMediaIDs) > communityMaxEntries {
		return c, errors.New("select at most 5000 Library entries")
	}
	seen := make(map[int]bool, len(c.SelectedMediaIDs))
	current := make(map[int]bool, len(items))
	for _, item := range items {
		current[item.ID] = true
	}
	for _, id := range c.SelectedMediaIDs {
		if id <= 0 || seen[id] || !current[id] {
			return c, errors.New("selection must contain unique current Library entries")
		}
		seen[id] = true
	}
	slices.Sort(c.SelectedMediaIDs)
	if c.Scope == "all" {
		c.SelectedMediaIDs = []int{}
	}
	return c, nil
}

func communityRandomToken() (string, error) {
	var data [32]byte
	if _, err := rand.Read(data[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(data[:]), nil
}

func communityEntryKey(salt string, id int) string {
	mac := hmac.New(sha256.New, []byte(salt))
	_, _ = mac.Write([]byte(strconv.Itoa(id)))
	return hex.EncodeToString(mac.Sum(nil))
}

func communityProjection(c communityConfiguration, salt string, items []Media, favorites []int) (communitySnapshot, []communityPreviewEntry, error) {
	snapshot := communitySnapshot{SchemaVersion: 1, Profile: communityProfile{DisplayName: c.DisplayName, Bio: c.Bio}, Options: communityOptions{c.ShareStatus, c.ShareRating, c.ShareFavorites}, Entries: []communityEntry{}, FavoriteKeys: []string{}}
	preview := []communityPreviewEntry{}
	selected := make(map[int]bool, len(c.SelectedMediaIDs))
	for _, id := range c.SelectedMediaIDs {
		selected[id] = true
	}
	favorite := make(map[int]bool, len(favorites))
	if c.ShareFavorites {
		for _, id := range favorites {
			favorite[id] = true
		}
	}
	for _, item := range items {
		if c.Scope != "all" && !selected[item.ID] {
			continue
		}
		if len(snapshot.Entries) >= communityMaxEntries {
			return snapshot, nil, errors.New("public collection exceeds 5000 entries; choose selected scope")
		}
		title := strings.TrimSpace(item.Title)
		if !utf8.ValidString(title) || title == "" || !slices.Contains(validTypes, item.Type) {
			return snapshot, nil, errors.New("a selected title has invalid public metadata")
		}
		if utf8.RuneCountInString(title) > 200 {
			title = string([]rune(title)[:200])
		}
		entry := communityEntry{Key: communityEntryKey(salt, item.ID), Title: title, Type: item.Type}
		if c.ShareStatus && slices.Contains(validStatuses, item.Status) {
			entry.Status = item.Status
		}
		if c.ShareRating && item.Rating >= 1 && item.Rating <= 10 {
			entry.Rating = item.Rating
		}
		snapshot.Entries = append(snapshot.Entries, entry)
		cover := communityPreviewCoverURL(item)
		preview = append(preview, communityPreviewEntry{Key: entry.Key, Title: title, Type: item.Type, CoverURL: cover, Status: entry.Status, Rating: entry.Rating, Favorite: favorite[item.ID]})
		if favorite[item.ID] {
			snapshot.FavoriteKeys = append(snapshot.FavoriteKeys, entry.Key)
		}
	}
	slices.SortFunc(snapshot.Entries, func(a, b communityEntry) int { return strings.Compare(a.Key, b.Key) })
	slices.SortFunc(preview, func(a, b communityPreviewEntry) int { return strings.Compare(a.Key, b.Key) })
	slices.Sort(snapshot.FavoriteKeys)
	return snapshot, preview, nil
}

func communityProjectionHash(c communityConfiguration, salt string, items []Media, favorites []int, avatar []byte) (string, error) {
	snapshot, preview, err := communityProjection(c, salt, items, favorites)
	if err != nil {
		return "", err
	}
	data, err := json.Marshal(struct {
		Configuration communityConfiguration
		Snapshot      communitySnapshot
		Preview       []communityPreviewEntry
		Avatar        string
	}{c, snapshot, preview, communityDigest(avatar)})
	if err != nil {
		return "", err
	}
	return communityDigest(data), nil
}

func communityDigest(data []byte) string {
	digest := sha256.Sum256(data)
	return hex.EncodeToString(digest[:])
}

// Every existing mutation persists through this hook. It compares only the
// allowlisted public projection and never performs network I/O or recurses.
func (s *store) reconcileCommunityLocked() {
	c := s.community
	if c == nil {
		return
	}
	current := make(map[int]bool, len(s.items))
	for _, item := range s.items {
		current[item.ID] = true
	}
	c.Configuration.SelectedMediaIDs = slices.DeleteFunc(slices.Clone(c.Configuration.SelectedMediaIDs), func(id int) bool { return !current[id] })
	if !c.Armed || c.Action == "delete" || c.State == "blocked" || c.CreationRejected {
		return
	}
	hash, err := communityProjectionHash(c.Configuration, c.KeySalt, s.items, s.favoriteMediaIDs, c.AvatarData)
	if err != nil {
		if c.DesiredHash != "" {
			c.DesiredHash = ""
			c.Epoch++
			c.Prepared = nil
			if s.communityCancel != nil {
				s.communityCancel()
			}
		}
		c.State = "failed"
		c.LastError = err.Error()
		return
	}
	if hash == c.DesiredHash {
		return
	}
	if s.communityCancel != nil {
		s.communityCancel()
	}
	c.DesiredHash = hash
	c.Revision++
	c.Epoch++
	c.Prepared = nil
	c.Attempts = 0
	c.NextAttempt = time.Time{}
	c.LastError = ""
	if c.Action != "create" && c.Action != "recover" {
		c.Action = "snapshot"
	}
	c.State = "pending"
}

func (s *store) pauseCommunityForRestoreLocked(previous *communityState) {
	// Keep the destination's unresolved authority tuple, never the donor's.
	// Disarming and advancing the binding fence prevent sends and stale acks.
	if previous != nil {
		s.community = cloneCommunity(previous)
	} else if s.community != nil {
		s.community = portableCommunitySnapshot(persistedStore{Community: s.community}).Community
	}
	if s.community == nil {
		return
	}
	s.community.Armed = false
	s.community.State = "paused"
	if s.community.Action != "delete" {
		s.community.Action = communityPendingBinding(s.community)
	}
	s.community.Epoch++
	s.community.BindingEpoch++
	s.community.Prepared = nil
	s.community.DesiredHash = ""
	s.community.Attempts = 0
	s.community.NextAttempt = time.Time{}
	s.community.LastError = "Backup restored. Preview and explicitly recover before publishing again."
	switch s.community.Action {
	case "create":
		s.community.LastError = "Backup restored with an unresolved creation. Preview and activate the existing handle to reconcile the same credentials."
	case "recover":
		s.community.LastError = "Backup restored with an unresolved recovery. Preview and recover using the original recovery key to reconcile the same credentials."
	case "delete":
		s.community.LastError = "Backup restored with an unconfirmed removal. Confirm removal again; recovery cannot replace it."
	default:
		s.community.InviteCode = ""
	}
}

func communityPendingBinding(c *communityState) string {
	if c == nil || c.PublisherToken == "" {
		return ""
	}
	if c.PendingRecoveryToken != "" && !c.RecoveryRejected {
		return "recover"
	}
	if c.ProfileID == 0 && !c.CreationRejected && !c.RecoveryRejected {
		return "create"
	}
	return ""
}

func communityHandleLocked(c *communityState) bool {
	return c != nil && c.PublisherToken != "" && !c.CreationRejected
}
