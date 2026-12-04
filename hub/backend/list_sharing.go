package main

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
)

const listSharingSchema = `
CREATE TABLE list_publishers (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 generation INTEGER NOT NULL DEFAULT 1 CHECK(generation>0),
 publisher_hash TEXT NOT NULL UNIQUE,
 recovery_hash TEXT NOT NULL UNIQUE,
 invite_hash TEXT NOT NULL UNIQUE,
 blocked INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE list_publisher_tokens (
 verifier TEXT PRIMARY KEY,
 publisher_id INTEGER NOT NULL REFERENCES list_publishers(id),
 generation INTEGER NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('publisher','recovery')),
 consumed INTEGER NOT NULL DEFAULT 0,
 next_publisher_hash TEXT NOT NULL DEFAULT '',
 next_recovery_hash TEXT NOT NULL DEFAULT '',
 next_generation INTEGER NOT NULL DEFAULT 0
);
ALTER TABLE invites ADD COLUMN consumed_list_publisher_id INTEGER REFERENCES list_publishers(id);
CREATE TABLE shared_lists (
 slug TEXT PRIMARY KEY,
 publisher_id INTEGER NOT NULL REFERENCES list_publishers(id),
 generation INTEGER NOT NULL,
 revision INTEGER NOT NULL CHECK(revision>0),
 active INTEGER NOT NULL,
 read_hash TEXT NOT NULL,
 content_hash TEXT NOT NULL,
 payload BLOB NOT NULL,
 published_at TEXT NOT NULL
);
CREATE INDEX shared_lists_owner ON shared_lists(publisher_id);
CREATE TABLE list_assets (
 publisher_id INTEGER NOT NULL REFERENCES list_publishers(id),
 generation INTEGER NOT NULL,
 asset_id TEXT NOT NULL,
 mime TEXT NOT NULL,
 data BLOB NOT NULL,
 created_at INTEGER NOT NULL,
 PRIMARY KEY(publisher_id,generation,asset_id)
);
CREATE TABLE list_asset_refs (
 slug TEXT NOT NULL REFERENCES shared_lists(slug),
 asset_id TEXT NOT NULL,
 PRIMARY KEY(slug,asset_id)
);
PRAGMA user_version=2;
`

type listOwner struct {
	PublisherID int64  `json:"publisherId"`
	Generation  int64  `json:"generation"`
	Origin      string `json:"origin"`
}

type listPublisherCreate struct {
	InviteCode     string `json:"inviteCode"`
	PublisherToken string `json:"publisherToken"`
	RecoveryToken  string `json:"recoveryToken"`
}

type listPublisherRecovery struct {
	PublisherID      int64  `json:"publisherId"`
	RecoveryToken    string `json:"recoveryToken"`
	PublisherToken   string `json:"publisherToken"`
	NewRecoveryToken string `json:"newRecoveryToken"`
}

type sharedListSnapshot struct {
	SchemaVersion int             `json:"schemaVersion"`
	Generation    int64           `json:"generation"`
	Revision      int64           `json:"revision"`
	Active        bool            `json:"active"`
	ReadToken     string          `json:"readToken"`
	Name          string          `json:"name"`
	Description   string          `json:"description"`
	ShareStatus   bool            `json:"shareStatus"`
	ShareRating   bool            `json:"shareRating"`
	Entries       []snapshotEntry `json:"entries"`
}

func (s sharedListSnapshot) validate() (string, string, error) {
	invalid := func() (string, string, error) {
		return "", "", problem(400, "invalid_list", "Invalid shared-list snapshot.")
	}
	if s.SchemaVersion != 1 || s.Generation < 1 || s.Revision < 1 || s.Entries == nil || len(s.Entries) > maxEntries {
		return invalid()
	}
	readHash, err := verifier(s.ReadToken)
	if err != nil || !boundedText(s.Name, 0, 120) || !boundedText(s.Description, 0, 2000) || (s.Active && strings.TrimSpace(s.Name) == "") {
		return invalid()
	}
	if !s.Active && (s.Name != "" || s.Description != "" || len(s.Entries) != 0 || s.ShareStatus || s.ShareRating) {
		return invalid()
	}
	seen := map[string]bool{}
	for _, e := range s.Entries {
		if !keyPattern.MatchString(e.Key) || seen[e.Key] || !boundedText(e.Title, 1, 200) || !validType(e.Type) || (e.CoverAssetID != "" && !hexPattern.MatchString(e.CoverAssetID)) || (e.Status != "" && (!s.ShareStatus || !validStatus(e.Status))) || (e.Rating != nil && (!s.ShareRating || *e.Rating < 1 || *e.Rating > 10)) {
			return invalid()
		}
		seen[e.Key] = true
	}
	// Curated entry order is meaningful. Never canonicalize this array by key.
	s.Generation, s.Revision = 0, 0
	s.ReadToken = readHash
	data, err := json.Marshal(s)
	if err != nil {
		return "", "", err
	}
	digest := sha256.Sum256(data)
	return hex.EncodeToString(digest[:]), readHash, nil
}

func authorizeListPublisher(ctx context.Context, tx *sql.Tx, hash string) (listOwner, error) {
	var o listOwner
	var current string
	var blocked bool
	err := tx.QueryRowContext(ctx, `SELECT p.id,p.generation,p.publisher_hash,p.blocked FROM list_publishers p JOIN list_publisher_tokens t ON t.publisher_id=p.id WHERE t.verifier=? AND t.kind='publisher' AND t.consumed=0 AND t.generation=p.generation`, hash).Scan(&o.PublisherID, &o.Generation, &current, &blocked)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && current != hash) {
		return o, problem(401, "unauthorized", "The list publication credential is no longer active.")
	}
	if err != nil {
		return o, err
	}
	if blocked {
		return o, problem(403, "publisher_blocked", "This list publisher is blocked.")
	}
	return o, nil
}

func (s *store) listPublisherStatus(ctx context.Context, hash string) (listOwner, error) {
	var result listOwner
	err := s.transaction(ctx, func(tx *sql.Tx) error { var err error; result, err = authorizeListPublisher(ctx, tx, hash); return err })
	result.Origin = s.origin
	return result, err
}
