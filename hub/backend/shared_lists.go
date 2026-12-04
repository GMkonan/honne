package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

type sharedListReceipt struct {
	ShareID     string `json:"shareId"`
	Generation  int64  `json:"generation"`
	Revision    int64  `json:"revision"`
	Active      bool   `json:"active"`
	ContentHash string `json:"contentHash"`
	PublishedAt string `json:"publishedAt"`
	PublicURL   string `json:"publicUrl"`
}

func (s *store) publishList(ctx context.Context, hash, slug string, input sharedListSnapshot) (sharedListReceipt, error) {
	var result sharedListReceipt
	if !hexPattern.MatchString(slug) || slug == input.ReadToken {
		return result, problem(400, "invalid_list", "Invalid list identifier.")
	}
	digest, readHash, err := input.validate()
	if err != nil {
		return result, err
	}
	// Read capabilities are represented only by verifiers on the hub.
	input.ReadToken = ""
	payload, err := json.Marshal(input)
	if err != nil {
		return result, err
	}
	err = s.transaction(ctx, func(tx *sql.Tx) error {
		o, err := authorizeListPublisher(ctx, tx, hash)
		if err != nil {
			return err
		}
		if input.Generation != o.Generation {
			return problem(409, "stale_generation", "The publisher generation changed.")
		}
		if err := tokenUnused(ctx, tx, readHash); err != nil {
			return err
		}
		var ownerID, generation, revision int64
		var oldHash, published string
		var active bool
		err = tx.QueryRowContext(ctx, "SELECT publisher_id,generation,revision,active,content_hash,published_at FROM shared_lists WHERE slug=?", slug).Scan(&ownerID, &generation, &revision, &active, &oldHash, &published)
		exists := err == nil
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if exists && ownerID != o.PublisherID {
			return problem(404, "not_found", "List not found.")
		}
		if exists && generation == o.Generation {
			if input.Revision < revision || (input.Revision == revision && digest != oldHash) {
				return problem(409, "stale_revision", "The list revision is stale or conflicts with accepted content.")
			}
			if input.Revision == revision {
				result = sharedListReceipt{slug, generation, revision, active, oldHash, published, s.origin + "/l/" + slug}
				return nil
			}
		}
		if !exists {
			var count int
			if err = tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM shared_lists WHERE publisher_id=?", o.PublisherID).Scan(&count); err != nil {
				return err
			}
			if count >= 5000 {
				return problem(413, "list_quota", "This publisher has reached its list quota.")
			}
		}
		if input.Active {
			var count int
			if err = tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM shared_lists WHERE publisher_id=? AND active=1 AND slug<>?", o.PublisherID, slug).Scan(&count); err != nil {
				return err
			}
			if count >= 100 {
				return problem(413, "list_quota", "Disable another shared list before publishing more lists.")
			}
			for _, entry := range input.Entries {
				if entry.CoverAssetID != "" {
					if err = tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM list_assets WHERE publisher_id=? AND generation=? AND asset_id=?", o.PublisherID, o.Generation, entry.CoverAssetID).Scan(&count); err != nil {
						return err
					}
					if count != 1 {
						return problem(400, "missing_asset", "Upload permitted list cover assets before publication.")
					}
				}
			}
		}
		published = s.now().UTC().Format(time.RFC3339Nano)
		_, err = tx.ExecContext(ctx, `INSERT INTO shared_lists(slug,publisher_id,generation,revision,active,read_hash,content_hash,payload,published_at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(slug) DO UPDATE SET generation=excluded.generation,revision=excluded.revision,active=excluded.active,read_hash=excluded.read_hash,content_hash=excluded.content_hash,payload=excluded.payload,published_at=excluded.published_at`, slug, o.PublisherID, o.Generation, input.Revision, input.Active, readHash, digest, payload, published)
		if err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, "DELETE FROM list_asset_refs WHERE slug=?", slug); err != nil {
			return err
		}
		for _, entry := range input.Entries {
			if entry.CoverAssetID != "" {
				if _, err = tx.ExecContext(ctx, "INSERT OR IGNORE INTO list_asset_refs(slug,asset_id) VALUES(?,?)", slug, entry.CoverAssetID); err != nil {
					return err
				}
			}
		}
		result = sharedListReceipt{slug, o.Generation, input.Revision, input.Active, digest, published, s.origin + "/l/" + slug}
		return nil
	})
	return result, err
}

func (s *store) saveListAsset(ctx context.Context, hash string, asset normalizedImage) (string, error) {
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		o, err := authorizeListPublisher(ctx, tx, hash)
		if err != nil {
			return err
		}
		var count int
		var total int64
		if _, err = tx.ExecContext(ctx, `DELETE FROM list_assets WHERE publisher_id=? AND created_at<? AND NOT EXISTS (SELECT 1 FROM list_asset_refs r JOIN shared_lists l ON l.slug=r.slug WHERE l.publisher_id=list_assets.publisher_id AND l.generation=list_assets.generation AND l.active=1 AND r.asset_id=list_assets.asset_id)`, o.PublisherID, s.now().Add(-24*time.Hour).Unix()); err != nil {
			return err
		}
		if err = tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM list_assets WHERE publisher_id=? AND generation=? AND asset_id=?", o.PublisherID, o.Generation, asset.ID).Scan(&count); err != nil {
			return err
		}
		if count > 0 {
			return nil
		}
		if err = tx.QueryRowContext(ctx, "SELECT COUNT(*),COALESCE(SUM(length(data)),0) FROM list_assets WHERE publisher_id=?", o.PublisherID).Scan(&count, &total); err != nil {
			return err
		}
		if count >= maxAssets || total+int64(len(asset.Data)) > maxAssetBytes {
			return problem(413, "asset_quota", "This list publisher has reached its image quota.")
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO list_assets(publisher_id,generation,asset_id,mime,data,created_at) VALUES(?,?,?,?,?,?)", o.PublisherID, o.Generation, asset.ID, asset.MIME, asset.Data, s.now().Unix())
		return err
	})
	return asset.ID, err
}

type sharedListPage struct {
	Name        string        `json:"name"`
	Description string        `json:"description"`
	ShareStatus bool          `json:"shareStatus"`
	ShareRating bool          `json:"shareRating"`
	PublishedAt string        `json:"publishedAt"`
	EntryCount  int           `json:"entryCount"`
	Entries     []publicEntry `json:"entries"`
	Total       int           `json:"total"`
	Page        int           `json:"page"`
	PageSize    int           `json:"pageSize"`
}

func readSharedSnapshot(ctx context.Context, tx *sql.Tx, slug, hash string) (sharedListSnapshot, int64, error) {
	var snapshot sharedListSnapshot
	var ownerID int64
	var data []byte
	if !hexPattern.MatchString(slug) {
		return snapshot, 0, problem(404, "not_found", "This shared list is unavailable.")
	}
	err := tx.QueryRowContext(ctx, `SELECT l.payload,l.publisher_id FROM shared_lists l JOIN list_publishers p ON p.id=l.publisher_id WHERE l.slug=? AND l.read_hash=? AND l.active=1 AND p.blocked=0 AND l.generation=p.generation`, slug, hash).Scan(&data, &ownerID)
	if errors.Is(err, sql.ErrNoRows) {
		return snapshot, 0, problem(404, "not_found", "This shared list is unavailable.")
	}
	if err != nil {
		return snapshot, 0, err
	}
	if err = json.Unmarshal(data, &snapshot); err != nil {
		return snapshot, 0, err
	}
	return snapshot, ownerID, nil
}

func (s *store) sharedList(ctx context.Context, slug, hash string, q listQuery) (sharedListPage, error) {
	result := sharedListPage{Entries: []publicEntry{}, Page: q.Page, PageSize: q.PageSize}
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		snapshot, _, err := readSharedSnapshot(ctx, tx, slug, hash)
		if err != nil {
			return err
		}
		result.Name, result.Description, result.ShareStatus, result.ShareRating = snapshot.Name, snapshot.Description, snapshot.ShareStatus, snapshot.ShareRating
		if err = tx.QueryRowContext(ctx, "SELECT published_at FROM shared_lists WHERE slug=?", slug).Scan(&result.PublishedAt); err != nil {
			return err
		}
		result.EntryCount = len(snapshot.Entries)
		for _, entry := range snapshot.Entries {
			if !strings.Contains(strings.ToLower(entry.Title), strings.ToLower(q.Search)) {
				continue
			}
			position := result.Total
			result.Total++
			if position < (q.Page-1)*q.PageSize || len(result.Entries) >= q.PageSize {
				continue
			}
			cover := ""
			if entry.CoverAssetID != "" {
				cover = "/api/public/lists/" + slug + "/assets/" + entry.CoverAssetID
			}
			result.Entries = append(result.Entries, publicEntry{Key: entry.Key, Title: entry.Title, Type: entry.Type, CoverURL: cover, Status: entry.Status, Rating: entry.Rating})
		}
		return nil
	})
	return result, err
}

func (s *store) sharedListAsset(ctx context.Context, slug, hash, assetID string) (normalizedImage, error) {
	var result normalizedImage
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		snapshot, owner, err := readSharedSnapshot(ctx, tx, slug, hash)
		if err != nil {
			return err
		}
		found := false
		for _, entry := range snapshot.Entries {
			if entry.CoverAssetID == assetID && assetID != "" {
				found = true
				break
			}
		}
		if !found {
			return problem(404, "not_found", "List image not found.")
		}
		err = tx.QueryRowContext(ctx, "SELECT asset_id,mime,data FROM list_assets WHERE publisher_id=? AND generation=? AND asset_id=?", owner, snapshot.Generation, assetID).Scan(&result.ID, &result.MIME, &result.Data)
		if errors.Is(err, sql.ErrNoRows) {
			return problem(404, "not_found", "List image not found.")
		}
		return err
	})
	return result, err
}
