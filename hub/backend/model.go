package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	maxSnapshotBytes = 8 << 20
	maxImageBytes    = 2 << 20
	maxEntries       = 5000
	maxAssetBytes    = 128 << 20
	maxAssets        = 5010
)

var (
	handlePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{1,30}[a-z0-9]$`)
	keyPattern    = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)
	hexPattern    = regexp.MustCompile(`^[a-f0-9]{64}$`)
)

type apiError struct {
	Status  int
	Code    string
	Message string
}

func (e *apiError) Error() string                    { return e.Message }
func problem(status int, code, message string) error { return &apiError{status, code, message} }

func validHandle(handle string) bool {
	if !handlePattern.MatchString(handle) {
		return false
	}
	switch handle {
	case "api", "admin", "assets", "u", "health":
		return false
	}
	return true
}

func verifier(token string) (string, error) {
	if !hexPattern.MatchString(token) {
		return "", problem(401, "unauthorized", "A valid profile credential is required.")
	}
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:]), nil
}

func boundedText(s string, min, max int) bool {
	if !utf8.ValidString(s) {
		return false
	}
	n := utf8.RuneCountInString(s)
	if n < min || n > max || (min > 0 && strings.TrimSpace(s) == "") {
		return false
	}
	for _, r := range s {
		if unicode.IsControl(r) && r != '\n' && r != '\t' {
			return false
		}
	}
	return true
}

type identity struct {
	DisplayName   string `json:"displayName"`
	Bio           string `json:"bio"`
	AvatarAssetID string `json:"avatarAssetId,omitempty"`
}

type shareOptions struct {
	ShareStatus    bool `json:"shareStatus"`
	ShareRating    bool `json:"shareRating"`
	ShareFavorites bool `json:"shareFavorites"`
}

type snapshotEntry struct {
	Key          string `json:"key"`
	Title        string `json:"title"`
	Type         string `json:"type"`
	CoverAssetID string `json:"coverAssetId,omitempty"`
	Status       string `json:"status,omitempty"`
	Rating       *int   `json:"rating,omitempty"`
}

type snapshot struct {
	SchemaVersion int             `json:"schemaVersion"`
	Generation    int64           `json:"generation"`
	Revision      int64           `json:"revision"`
	Profile       identity        `json:"profile"`
	Options       shareOptions    `json:"options"`
	Entries       []snapshotEntry `json:"entries"`
	FavoriteKeys  []string        `json:"favoriteKeys"`
}

func validType(value string) bool {
	switch value {
	case "anime", "series", "movie", "book", "manga", "light_novel", "game":
		return true
	}
	return false
}
func validStatus(value string) bool {
	switch value {
	case "planned", "in_progress", "completed", "paused", "dropped":
		return true
	}
	return false
}

// A canonical content digest excludes transport sequence numbers and array ordering.
func (s *snapshot) validate() (string, error) {
	invalid := func(field string) (string, error) {
		return "", problem(400, "invalid_snapshot", "Invalid public snapshot: "+field+".")
	}
	if s.SchemaVersion != 1 || s.Generation < 1 || s.Revision < 1 {
		return invalid("schemaVersion, generation or revision")
	}
	if !boundedText(s.Profile.DisplayName, 1, 80) || !boundedText(s.Profile.Bio, 0, 500) {
		return invalid("public identity")
	}
	if s.Profile.AvatarAssetID != "" && !hexPattern.MatchString(s.Profile.AvatarAssetID) {
		return invalid("avatar asset")
	}
	if s.Entries == nil || s.FavoriteKeys == nil || len(s.Entries) > maxEntries || len(s.FavoriteKeys) > len(s.Entries) {
		return invalid("entries or favoriteKeys")
	}
	keys := make(map[string]bool, len(s.Entries))
	for _, e := range s.Entries {
		if !keyPattern.MatchString(e.Key) || keys[e.Key] || !boundedText(e.Title, 1, 200) || !validType(e.Type) {
			return invalid("entry key, title or type")
		}
		keys[e.Key] = true
		if e.CoverAssetID != "" && !hexPattern.MatchString(e.CoverAssetID) {
			return invalid("cover asset")
		}
		if e.Status != "" && (!s.Options.ShareStatus || !validStatus(e.Status)) {
			return invalid("status disclosure")
		}
		if e.Rating != nil && (!s.Options.ShareRating || *e.Rating < 1 || *e.Rating > 10) {
			return invalid("rating disclosure")
		}
	}
	seen := make(map[string]bool, len(s.FavoriteKeys))
	for _, key := range s.FavoriteKeys {
		if !s.Options.ShareFavorites || !keys[key] || seen[key] {
			return invalid("favorite disclosure")
		}
		seen[key] = true
	}
	sort.Slice(s.Entries, func(i, j int) bool { return s.Entries[i].Key < s.Entries[j].Key })
	sort.Strings(s.FavoriteKeys)
	content := struct {
		Profile      identity        `json:"profile"`
		Options      shareOptions    `json:"options"`
		Entries      []snapshotEntry `json:"entries"`
		FavoriteKeys []string        `json:"favoriteKeys"`
	}{s.Profile, s.Options, s.Entries, s.FavoriteKeys}
	encoded, err := json.Marshal(content)
	if err != nil {
		return "", fmt.Errorf("encode canonical snapshot: %w", err)
	}
	digest := sha256.Sum256(encoded)
	return hex.EncodeToString(digest[:]), nil
}

type binding struct {
	ProfileID  int64  `json:"profileId"`
	Handle     string `json:"handle"`
	Generation int64  `json:"generation"`
	PublicURL  string `json:"publicUrl"`
}

type publisherStatus struct {
	binding
	State       string `json:"state"`
	Revision    int64  `json:"revision"`
	PublishedAt string `json:"publishedAt,omitempty"`
}

type summary struct {
	Handle        string `json:"handle"`
	DisplayName   string `json:"displayName"`
	Bio           string `json:"bio"`
	AvatarURL     string `json:"avatarUrl"`
	EntryCount    int    `json:"entryCount"`
	FavoriteCount int    `json:"favoriteCount"`
	PublishedAt   string `json:"publishedAt"`
}

type publicProfile struct {
	summary
	shareOptions
}

type publicEntry struct {
	Key      string `json:"key"`
	Title    string `json:"title"`
	Type     string `json:"type"`
	CoverURL string `json:"coverUrl"`
	Status   string `json:"status,omitempty"`
	Rating   *int   `json:"rating,omitempty"`
	Favorite bool   `json:"favorite"`
}

func assetURL(handle, id string) string {
	if id == "" {
		return ""
	}
	return "/api/public/profiles/" + handle + "/assets/" + id
}
