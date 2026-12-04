package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

type listSharePolicy struct {
	ShareStatus bool `json:"shareStatus"`
	ShareRating bool `json:"shareRating"`
}

type listShareState struct {
	ListID          int             `json:"listId"`
	Policy          listSharePolicy `json:"policy"`
	Active          bool            `json:"active"`
	State           string          `json:"state"`
	Action          string          `json:"action,omitempty"`
	Slug            string          `json:"slug,omitempty"`
	ReadToken       string          `json:"readToken,omitempty"`
	ConfirmedURL    string          `json:"confirmedUrl,omitempty"`
	Revision        int64           `json:"revision,omitempty"`
	Epoch           int64           `json:"epoch,omitempty"`
	DesiredHash     string          `json:"desiredHash,omitempty"`
	Prepared        []byte          `json:"prepared,omitempty"`
	Attempts        int             `json:"attempts,omitempty"`
	NextAttempt     time.Time       `json:"nextAttempt,omitempty"`
	LastError       string          `json:"lastError,omitempty"`
	LastPublishedAt string          `json:"lastPublishedAt,omitempty"`
}

type listSharingState struct {
	HubURL               string            `json:"hubUrl,omitempty"`
	Origin               string            `json:"origin,omitempty"`
	Armed                bool              `json:"armed"`
	State                string            `json:"state"`
	Action               string            `json:"action,omitempty"`
	PublisherID          int64             `json:"publisherId,omitempty"`
	Generation           int64             `json:"generation,omitempty"`
	PublisherToken       string            `json:"publisherToken,omitempty"`
	RecoveryToken        string            `json:"recoveryToken,omitempty"`
	PendingRecoveryToken string            `json:"pendingRecoveryToken,omitempty"`
	InviteCode           string            `json:"inviteCode,omitempty"`
	KeySalt              string            `json:"keySalt,omitempty"`
	CreationRejected     bool              `json:"creationRejected,omitempty"`
	Epoch                int64             `json:"epoch,omitempty"`
	Attempts             int               `json:"attempts,omitempty"`
	NextAttempt          time.Time         `json:"nextAttempt,omitempty"`
	LastError            string            `json:"lastError,omitempty"`
	Shares               []listShareState  `json:"shares"`
	AssetIDs             map[string]string `json:"assetIds,omitempty"`
}

type listSharedEntry struct {
	Key          string `json:"key"`
	Title        string `json:"title"`
	Type         string `json:"type"`
	CoverAssetID string `json:"coverAssetId,omitempty"`
	Status       string `json:"status,omitempty"`
	Rating       int    `json:"rating,omitempty"`
}

type listSharedSnapshot struct {
	SchemaVersion int               `json:"schemaVersion"`
	Generation    int64             `json:"generation"`
	Revision      int64             `json:"revision"`
	Active        bool              `json:"active"`
	ReadToken     string            `json:"readToken"`
	Name          string            `json:"name"`
	Description   string            `json:"description"`
	ShareStatus   bool              `json:"shareStatus"`
	ShareRating   bool              `json:"shareRating"`
	Entries       []listSharedEntry `json:"entries"`
}

type listSharedPreviewEntry struct {
	Key      string `json:"key"`
	Title    string `json:"title"`
	Type     string `json:"type"`
	CoverURL string `json:"coverUrl"`
	Status   string `json:"status,omitempty"`
	Rating   int    `json:"rating,omitempty"`
}

func cloneListSharing(state *listSharingState) *listSharingState {
	if state == nil {
		return nil
	}
	copy := *state
	copy.Shares = append([]listShareState{}, state.Shares...)
	for i := range copy.Shares {
		copy.Shares[i].Prepared = slices.Clone(copy.Shares[i].Prepared)
	}
	copy.AssetIDs = maps.Clone(state.AssetIDs)
	return &copy
}

func validateListSharing(snapshot persistedStore) error {
	c := snapshot.ListSharing
	if c == nil {
		return nil
	}
	if snapshot.Version < 14 {
		return errors.New("list sharing requires backup version 14")
	}
	if c.PublisherID < 0 || c.Generation < 0 || c.Epoch < 0 || c.Epoch == math.MaxInt64 || c.Attempts < 0 || c.Attempts > 6 || len(c.Shares) > 5000 || len(c.AssetIDs) > 10000 {
		return errors.New("invalid list-sharing counters")
	}
	if !slices.Contains([]string{"disabled", "pending", "ready", "failed", "paused", "blocked"}, c.State) || !slices.Contains([]string{"", "register", "recover"}, c.Action) {
		return errors.New("invalid list publisher state")
	}
	for _, origin := range []string{c.HubURL, c.Origin} {
		if origin != "" {
			if normalized, err := listSharingOrigin(origin, true); err != nil || normalized != origin {
				return errors.New("invalid list-sharing origin")
			}
		}
	}
	for _, token := range []string{c.PublisherToken, c.RecoveryToken, c.PendingRecoveryToken, c.InviteCode, c.KeySalt} {
		if token != "" && !communityCredentialPattern.MatchString(token) {
			return errors.New("invalid list-sharing credential")
		}
	}
	if c.PublisherToken != "" && (c.RecoveryToken == "" || c.KeySalt == "" || c.HubURL == "") {
		return errors.New("incomplete list publisher binding")
	}
	if c.PublisherToken == "" && (c.RecoveryToken != "" || c.PendingRecoveryToken != "" || c.Armed) {
		return errors.New("incomplete list publisher authority")
	}
	if c.Action == "recover" && (c.PendingRecoveryToken == "" || c.PublisherID < 1) {
		return errors.New("incomplete list publisher recovery")
	}
	seen := map[int]bool{}
	slugs := map[string]bool{}
	preparedBytes := 0
	for _, share := range c.Shares {
		if share.ListID < 1 || seen[share.ListID] || share.Revision < 0 || share.Epoch < 0 || share.Revision == math.MaxInt64 || share.Epoch == math.MaxInt64 || share.Attempts < 0 || share.Attempts > 6 || len(share.Prepared) > 8<<20 {
			return errors.New("invalid shared-list state")
		}
		seen[share.ListID] = true
		if !slices.Contains([]string{"disabled", "pending", "published", "failed", "paused", "removing", "removed", "blocked"}, share.State) || !slices.Contains([]string{"", "publish", "rotate", "remove"}, share.Action) {
			return errors.New("invalid shared-list action")
		}
		if share.Slug != "" {
			if !communityCredentialPattern.MatchString(share.Slug) || slugs[share.Slug] {
				return errors.New("invalid shared-list mapping")
			}
			slugs[share.Slug] = true
		}
		if share.ReadToken != "" && !communityCredentialPattern.MatchString(share.ReadToken) {
			return errors.New("invalid list read capability")
		}
		if share.ConfirmedURL != "" {
			prefix := c.Origin + "/l/" + share.Slug + "#"
			if c.Origin == "" || share.Slug == "" || !strings.HasPrefix(share.ConfirmedURL, prefix) || !communityCredentialPattern.MatchString(strings.TrimPrefix(share.ConfirmedURL, prefix)) {
				return errors.New("invalid confirmed list link")
			}
		}
		preparedBytes += len(share.Prepared)
		if preparedBytes > 8<<20 {
			return errors.New("pending list publications exceed size limits")
		}
		if len(share.Prepared) > 0 {
			var frozen listSharedSnapshot
			if err := decodeStrictSQLitePayload(string(share.Prepared), &frozen); err != nil || frozen.SchemaVersion != 1 || frozen.Generation != c.Generation || frozen.Revision != share.Revision || frozen.ReadToken != share.ReadToken || frozen.Active != share.Active || frozen.Entries == nil || len(frozen.Entries) > communityMaxEntries {
				return errors.New("invalid frozen list publication")
			}
		}
		if share.Active && (share.Slug == "" || share.ReadToken == "" || c.PublisherToken == "") {
			return errors.New("incomplete active shared list")
		}
	}
	return nil
}

func (s *store) listProjectionLocked(c *listSharingState, share listShareState) (listSharedSnapshot, []listSharedPreviewEntry, string, error) {
	result := listSharedSnapshot{SchemaVersion: 1, Generation: c.Generation, Revision: share.Revision, Active: share.Active, ReadToken: share.ReadToken, Entries: []listSharedEntry{}}
	preview := []listSharedPreviewEntry{}
	if share.Active {
		index := slices.IndexFunc(s.personalLists, func(list personalList) bool { return list.ID == share.ListID })
		if index < 0 {
			return result, preview, "", errPersonalListNotFound
		}
		list := s.personalLists[index]
		if len(list.MediaIDs) > communityMaxEntries {
			return result, preview, "", errors.New("shared lists support at most 5000 titles")
		}
		result.Name, result.Description = list.Name, list.Description
		result.ShareStatus, result.ShareRating = share.Policy.ShareStatus, share.Policy.ShareRating
		byID := make(map[int]Media, len(s.items))
		for _, item := range s.items {
			byID[item.ID] = item
		}
		for _, id := range list.MediaIDs {
			item, exists := byID[id]
			if !exists {
				continue
			}
			title := strings.TrimSpace(item.Title)
			if !utf8.ValidString(title) || title == "" || !slices.Contains(validTypes, item.Type) {
				return result, preview, "", errors.New("a selected title has invalid public metadata")
			}
			if utf8.RuneCountInString(title) > 200 {
				title = string([]rune(title)[:200])
			}
			hash := hmac.New(sha256.New, []byte(c.KeySalt))
			_, _ = fmt.Fprintf(hash, "list:%d:media:%d", list.ID, id)
			entry := listSharedEntry{Key: hex.EncodeToString(hash.Sum(nil)), Title: title, Type: item.Type}
			if share.Policy.ShareStatus && slices.Contains(validStatuses, item.Status) {
				entry.Status = item.Status
			}
			if share.Policy.ShareRating && item.Rating >= 1 && item.Rating <= 10 {
				entry.Rating = item.Rating
			}
			result.Entries = append(result.Entries, entry)
			preview = append(preview, listSharedPreviewEntry{Key: entry.Key, Title: title, Type: item.Type, CoverURL: communityPreviewCoverURL(item), Status: entry.Status, Rating: entry.Rating})
		}
	}
	data, err := json.Marshal(struct {
		Name        string
		Description string
		Active      bool
		Policy      listSharePolicy
		Entries     []listSharedPreviewEntry
		ReadHash    string
	}{result.Name, result.Description, result.Active, listSharePolicy{result.ShareStatus, result.ShareRating}, preview, communityDigest([]byte(share.ReadToken))})
	if err != nil {
		return result, preview, "", err
	}
	return result, preview, communityDigest(data), nil
}

func (s *store) reconcileListSharingLocked() {
	c := s.listSharing
	if c == nil || !c.Armed || c.State == "blocked" {
		return
	}
	for i := range c.Shares {
		share := &c.Shares[i]
		if share.State == "paused" || share.State == "disabled" || share.State == "removed" || share.State == "blocked" {
			continue
		}
		if share.Active && !slices.ContainsFunc(s.personalLists, func(list personalList) bool { return list.ID == share.ListID }) {
			share.Active = false
			share.Action = "remove"
		}
		_, _, hash, err := s.listProjectionLocked(c, *share)
		if err != nil {
			share.State = "failed"
			share.LastError = err.Error()
			continue
		}
		if hash == share.DesiredHash {
			continue
		}
		if share.Revision >= math.MaxInt64-1 || share.Epoch >= math.MaxInt64-1 {
			share.State = "blocked"
			share.LastError = "List publication counters exhausted."
			continue
		}
		if s.listSharingCancel != nil {
			s.listSharingCancel()
		}
		share.DesiredHash = hash
		share.Revision++
		share.Epoch++
		share.Prepared = nil
		share.Attempts = 0
		share.NextAttempt = time.Time{}
		share.LastError = ""
		if !share.Active {
			share.Action = "remove"
			share.State = "removing"
		} else {
			if share.Action != "rotate" {
				share.Action = "publish"
			}
			share.State = "pending"
		}
	}
}

func portableListSharingSnapshot(snapshot persistedStore) persistedStore {
	if snapshot.ListSharing == nil {
		return snapshot
	}
	c := snapshot.ListSharing
	copy := &listSharingState{State: "paused", HubURL: c.HubURL, Origin: c.Origin, PublisherID: c.PublisherID, KeySalt: c.KeySalt, Shares: []listShareState{}}
	for _, share := range c.Shares {
		copy.Shares = append(copy.Shares, listShareState{ListID: share.ListID, Policy: share.Policy, State: "paused", Slug: share.Slug})
	}
	snapshot.ListSharing = copy
	return snapshot
}

func (s *store) pauseListSharingForRestoreLocked(previous *listSharingState) {
	if previous != nil {
		s.listSharing = cloneListSharing(previous)
	} else {
		s.listSharing = portableListSharingSnapshot(persistedStore{ListSharing: s.listSharing}).ListSharing
	}
	c := s.listSharing
	if c == nil {
		return
	}
	c.Armed = false
	c.State = "paused"
	c.Epoch = min(c.Epoch+1, math.MaxInt64-1)
	c.Attempts = 0
	c.NextAttempt = time.Time{}
	c.LastError = "Backup restored. Review each list before sharing again."
	for i := range c.Shares {
		share := &c.Shares[i]
		share.Active = false
		share.State = "paused"
		share.Epoch = min(share.Epoch+1, math.MaxInt64-1)
		share.Prepared = nil
		share.Attempts = 0
		share.NextAttempt = time.Time{}
		share.LastError = "Sharing paused after restore. Old links may remain accessible until removal is confirmed."
	}
}
