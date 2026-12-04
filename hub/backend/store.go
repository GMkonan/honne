package main

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"
)

type store struct {
	db     *sql.DB
	origin string
	now    func() time.Time
}

const schema = `
CREATE TABLE profiles (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 handle TEXT NOT NULL UNIQUE,
 recovery_hash TEXT NOT NULL UNIQUE,
 creation_invite_hash TEXT NOT NULL,
 publisher_hash TEXT,
 generation INTEGER NOT NULL CHECK(generation > 0),
 state TEXT NOT NULL CHECK(state IN ('active','removed','suspended')),
 operator_blocked INTEGER NOT NULL DEFAULT 0,
 revision INTEGER NOT NULL DEFAULT 0,
 content_hash TEXT NOT NULL DEFAULT '',
 published_at TEXT NOT NULL DEFAULT '',
 display_name TEXT NOT NULL DEFAULT '',
 display_name_search TEXT NOT NULL DEFAULT '',
 bio TEXT NOT NULL DEFAULT '',
 avatar_asset_id TEXT NOT NULL DEFAULT '',
 share_status INTEGER NOT NULL DEFAULT 0,
 share_rating INTEGER NOT NULL DEFAULT 0,
 share_favorites INTEGER NOT NULL DEFAULT 0,
 entry_count INTEGER NOT NULL DEFAULT 0,
 favorite_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE publisher_tokens (
 verifier TEXT PRIMARY KEY,
 profile_id INTEGER NOT NULL REFERENCES profiles(id),
 generation INTEGER NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('current','retired','deleted','suspended','moderated')),
 receipt_generation INTEGER
);
CREATE TABLE recovery_tokens (
 verifier TEXT PRIMARY KEY,
 profile_id INTEGER NOT NULL REFERENCES profiles(id),
 generation INTEGER NOT NULL,
 consumed INTEGER NOT NULL DEFAULT 0,
 next_generation INTEGER,
 next_publisher_hash TEXT,
 next_recovery_hash TEXT
);
CREATE TABLE invites (
 verifier TEXT PRIMARY KEY,
 expires_at INTEGER NOT NULL,
 consumed_profile_id INTEGER REFERENCES profiles(id)
);
CREATE TABLE assets (
 profile_id INTEGER NOT NULL REFERENCES profiles(id),
 generation INTEGER NOT NULL,
 asset_id TEXT NOT NULL,
 mime TEXT NOT NULL,
 data BLOB NOT NULL,
 created_at INTEGER NOT NULL,
 PRIMARY KEY(profile_id, generation, asset_id)
);
CREATE TABLE entries (
 profile_id INTEGER NOT NULL REFERENCES profiles(id),
 entry_key TEXT NOT NULL,
 title TEXT NOT NULL,
 title_search TEXT NOT NULL,
 type TEXT NOT NULL,
 cover_asset_id TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL DEFAULT '',
 rating INTEGER,
 favorite INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(profile_id, entry_key)
);
CREATE INDEX profiles_directory ON profiles(state, published_at DESC, handle);
CREATE INDEX entries_sort ON entries(profile_id, title_search, entry_key);
PRAGMA user_version = 1;
`

func openStore(path, origin string) (*store, error) {
	if path == "" || path == ":memory:" {
		return nil, fmt.Errorf("SQLITE_PATH must name a persistent database file")
	}
	absolute, err := filepath.Abs(path)
	if err != nil {
		return nil, fmt.Errorf("resolve database path: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(absolute), 0700); err != nil {
		return nil, fmt.Errorf("create database directory: %w", err)
	}
	dir, err := os.Stat(filepath.Dir(absolute))
	if err != nil || dir.Mode().Perm()&0022 != 0 {
		return nil, fmt.Errorf("database directory must not be group or world writable")
	}
	info, err := os.Lstat(absolute)
	if err == nil {
		if !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 {
			return nil, fmt.Errorf("database must be a regular private file (0600)")
		}
	} else if errors.Is(err, os.ErrNotExist) {
		file, createErr := os.OpenFile(absolute, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
		if createErr != nil {
			return nil, fmt.Errorf("create private database: %w", createErr)
		}
		if err := file.Close(); err != nil {
			return nil, fmt.Errorf("close database file: %w", err)
		}
	} else {
		return nil, fmt.Errorf("inspect database: %w", err)
	}
	u := url.URL{Scheme: "file", Path: absolute}
	q := u.Query()
	q.Add("_pragma", "busy_timeout(5000)")
	q.Add("_pragma", "foreign_keys(1)")
	q.Add("_pragma", "journal_mode(WAL)")
	q.Add("_pragma", "synchronous(FULL)")
	q.Set("_txlock", "immediate")
	u.RawQuery = q.Encode()
	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		return nil, fmt.Errorf("open hub database: %w", err)
	}
	db.SetMaxOpenConns(1)
	s := &store{db: db, origin: origin, now: time.Now}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	err = s.transaction(ctx, func(tx *sql.Tx) error {
		var version int
		if err := tx.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
			return err
		}
		switch version {
		case 0:
			if _, err := tx.ExecContext(ctx, schema); err != nil {
				return err
			}
		case 1:
		case 2:
			return nil
		default:
			return fmt.Errorf("unsupported hub database version %d", version)
		}
		_, err := tx.ExecContext(ctx, listSharingSchema)
		return err
	})
	if err != nil {
		db.Close()
		return nil, fmt.Errorf("initialize hub database: %w", err)
	}
	return s, nil
}

func (s *store) close() error { return s.db.Close() }

func (s *store) transaction(ctx context.Context, fn func(*sql.Tx) error) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin hub transaction: %w", err)
	}
	defer tx.Rollback()
	if err := fn(tx); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit hub transaction: %w", err)
	}
	return nil
}

func randomCredential() (string, error) {
	var value [32]byte
	if _, err := rand.Read(value[:]); err != nil {
		return "", fmt.Errorf("generate credential: %w", err)
	}
	return hex.EncodeToString(value[:]), nil
}

func (s *store) issueInvite(ctx context.Context, expires time.Duration, deliver func(string) error) error {
	if expires <= 0 || expires > 30*24*time.Hour {
		return fmt.Errorf("invite expiration must be positive and at most 720h")
	}
	code, err := randomCredential()
	if err != nil {
		return err
	}
	hash, _ := verifier(code)
	return s.transaction(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "INSERT INTO invites(verifier,expires_at) VALUES(?,?)", hash, s.now().Add(expires).Unix()); err != nil {
			return fmt.Errorf("save invite: %w", err)
		}
		// Delivery failure rolls back issuance; only the protected file receives the secret.
		return deliver(code)
	})
}

type owner struct {
	ID          int64
	Handle      string
	Generation  int64
	State       string
	Revision    int64
	PublishedAt string
	ContentHash string
}

func (s *store) binding(o owner) binding {
	return binding{o.ID, o.Handle, o.Generation, s.origin + "/u/" + o.Handle}
}

func authorize(ctx context.Context, tx *sql.Tx, hash string) (owner, error) {
	var o owner
	var tokenState string
	var tokenGeneration int64
	var current sql.NullString
	var operatorBlocked bool
	err := tx.QueryRowContext(ctx, `SELECT p.id,p.handle,p.generation,p.state,p.revision,p.published_at,p.content_hash,t.status,t.generation,p.publisher_hash,p.operator_blocked
 FROM profiles p JOIN publisher_tokens t ON t.profile_id=p.id WHERE t.verifier=?`, hash).
		Scan(&o.ID, &o.Handle, &o.Generation, &o.State, &o.Revision, &o.PublishedAt, &o.ContentHash, &tokenState, &tokenGeneration, &current, &operatorBlocked)
	if errors.Is(err, sql.ErrNoRows) {
		return o, problem(401, "unauthorized", "The publication credential is no longer active. Recover the profile explicitly.")
	}
	if err != nil {
		return o, err
	}
	if operatorBlocked {
		return o, problem(403, "profile_blocked", "The hub operator has blocked this profile. Contact the operator.")
	}
	if o.State != "active" || tokenState != "current" || tokenGeneration != o.Generation || !current.Valid || current.String != hash {
		return o, problem(401, "unauthorized", "The publication credential is no longer active. Recover the profile explicitly.")
	}
	return o, nil
}

func clearProjection(ctx context.Context, tx *sql.Tx, id int64) error {
	if _, err := tx.ExecContext(ctx, "DELETE FROM entries WHERE profile_id=?", id); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM assets WHERE profile_id=?", id); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `UPDATE profiles SET revision=0,content_hash='',published_at='',display_name='',display_name_search='',bio='',avatar_asset_id='',share_status=0,share_rating=0,share_favorites=0,entry_count=0,favorite_count=0 WHERE id=?`, id)
	return err
}
