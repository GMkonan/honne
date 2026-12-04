package main

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"errors"
	"strings"
	"time"
)

type createRequest struct {
	InviteCode     string `json:"inviteCode"`
	Handle         string `json:"handle"`
	PublisherToken string `json:"publisherToken"`
	RecoveryToken  string `json:"recoveryToken"`
}

type recoverRequest struct {
	Handle           string `json:"handle"`
	RecoveryToken    string `json:"recoveryToken"`
	PublisherToken   string `json:"publisherToken"`
	NewRecoveryToken string `json:"newRecoveryToken"`
}

func tokenUnused(ctx context.Context, tx *sql.Tx, hash string) error {
	var count int
	if err := tx.QueryRowContext(ctx, "SELECT (SELECT COUNT(*) FROM publisher_tokens WHERE verifier=?)+(SELECT COUNT(*) FROM recovery_tokens WHERE verifier=?)+(SELECT COUNT(*) FROM list_publisher_tokens WHERE verifier=?)", hash, hash, hash).Scan(&count); err != nil {
		return err
	}
	if count != 0 {
		return problem(409, "credential_conflict", "Use newly generated credentials that have never been used.")
	}
	return nil
}

func (s *store) create(ctx context.Context, req createRequest) (binding, bool, error) {
	var result binding
	if !validHandle(req.Handle) {
		return result, false, problem(400, "invalid_handle", "Handle must be 3–32 lowercase letters, digits, underscores or hyphens, with alphanumeric ends, and not reserved.")
	}
	pub, err := verifier(req.PublisherToken)
	if err != nil {
		return result, false, err
	}
	recovery, err := verifier(req.RecoveryToken)
	if err != nil {
		return result, false, err
	}
	invite, err := verifier(req.InviteCode)
	if err != nil {
		return result, false, problem(400, "invalid_invite", "A valid unexpired invite is required.")
	}
	if pub == recovery {
		return result, false, problem(400, "invalid_credentials", "Publication and recovery credentials must differ.")
	}
	created := false
	err = s.transaction(ctx, func(tx *sql.Tx) error {
		var existing owner
		var oldPub sql.NullString
		var oldRecovery, oldInvite string
		err := tx.QueryRowContext(ctx, "SELECT id,handle,generation,state,publisher_hash,recovery_hash,creation_invite_hash FROM profiles WHERE handle=?", req.Handle).
			Scan(&existing.ID, &existing.Handle, &existing.Generation, &existing.State, &oldPub, &oldRecovery, &oldInvite)
		if err == nil {
			if existing.State == "active" && oldPub.Valid && subtle.ConstantTimeCompare([]byte(oldPub.String), []byte(pub)) == 1 && subtle.ConstantTimeCompare([]byte(oldRecovery), []byte(recovery)) == 1 && subtle.ConstantTimeCompare([]byte(oldInvite), []byte(invite)) == 1 {
				result = s.binding(existing)
				return nil
			}
			return problem(409, "handle_unavailable", "This handle is unavailable. Use recovery only if you own it.")
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if err := tokenUnused(ctx, tx, pub); err != nil {
			return err
		}
		if err := tokenUnused(ctx, tx, recovery); err != nil {
			return err
		}
		var expires int64
		var consumed sql.NullInt64
		err = tx.QueryRowContext(ctx, "SELECT expires_at,COALESCE(consumed_profile_id,consumed_list_publisher_id) FROM invites WHERE verifier=?", invite).Scan(&expires, &consumed)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && (consumed.Valid || expires <= s.now().Unix())) {
			return problem(400, "invalid_invite", "The invite is invalid, expired or already used.")
		}
		if err != nil {
			return err
		}
		row, err := tx.ExecContext(ctx, "INSERT INTO profiles(handle,recovery_hash,creation_invite_hash,publisher_hash,generation,state) VALUES(?,?,?,?,1,'active')", req.Handle, recovery, invite, pub)
		if err != nil {
			return err
		}
		id, err := row.LastInsertId()
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO publisher_tokens(verifier,profile_id,generation,status) VALUES(?,?,1,'current')", pub, id); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO recovery_tokens(verifier,profile_id,generation) VALUES(?,?,1)", recovery, id); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE invites SET consumed_profile_id=? WHERE verifier=?", id, invite); err != nil {
			return err
		}
		result = s.binding(owner{ID: id, Handle: req.Handle, Generation: 1})
		created = true
		return nil
	})
	return result, created, err
}

func (s *store) recover(ctx context.Context, req recoverRequest) (binding, error) {
	var result binding
	if !validHandle(req.Handle) {
		return result, problem(400, "invalid_handle", "A valid canonical handle is required.")
	}
	recovery, err := verifier(req.RecoveryToken)
	if err != nil {
		return result, err
	}
	pub, err := verifier(req.PublisherToken)
	if err != nil {
		return result, err
	}
	newRecovery, err := verifier(req.NewRecoveryToken)
	if err != nil {
		return result, err
	}
	if pub == recovery || pub == newRecovery || recovery == newRecovery {
		return result, problem(400, "invalid_credentials", "Recovery requires distinct, newly generated publication and recovery credentials.")
	}
	err = s.transaction(ctx, func(tx *sql.Tx) error {
		var o owner
		var savedRecovery string
		var current sql.NullString
		var operatorBlocked bool
		err := tx.QueryRowContext(ctx, "SELECT id,handle,generation,state,recovery_hash,publisher_hash,operator_blocked FROM profiles WHERE handle=?", req.Handle).
			Scan(&o.ID, &o.Handle, &o.Generation, &o.State, &savedRecovery, &current, &operatorBlocked)
		if errors.Is(err, sql.ErrNoRows) {
			return problem(401, "unauthorized", "Handle or recovery credential is invalid.")
		}
		if err != nil {
			return err
		}
		if subtle.ConstantTimeCompare([]byte(savedRecovery), []byte(recovery)) != 1 {
			var receiptGeneration sql.NullInt64
			var receiptPub, receiptRecovery sql.NullString
			err := tx.QueryRowContext(ctx, "SELECT next_generation,next_publisher_hash,next_recovery_hash FROM recovery_tokens WHERE verifier=? AND profile_id=? AND consumed=1", recovery, o.ID).
				Scan(&receiptGeneration, &receiptPub, &receiptRecovery)
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
			if err == nil && !operatorBlocked && o.State == "active" && current.Valid && receiptGeneration.Valid && receiptGeneration.Int64 == o.Generation && receiptPub.String == pub && receiptRecovery.String == newRecovery && current.String == pub && savedRecovery == newRecovery {
				result = s.binding(o)
				return nil
			}
			return problem(401, "invalid_recovery", "This recovery credential is invalid or already consumed. Use the newest saved recovery key.")
		}
		if operatorBlocked {
			return problem(403, "profile_blocked", "The hub operator has blocked this profile. Contact the operator.")
		}
		if err := tokenUnused(ctx, tx, pub); err != nil {
			return err
		}
		if err := tokenUnused(ctx, tx, newRecovery); err != nil {
			return err
		}
		if o.Generation == 9223372036854775807 {
			return problem(409, "generation_exhausted", "The profile cannot rotate credentials.")
		}
		if err := clearProjection(ctx, tx, o.ID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE publisher_tokens SET status='retired' WHERE profile_id=? AND status='current'", o.ID); err != nil {
			return err
		}
		o.Generation++
		if _, err := tx.ExecContext(ctx, "UPDATE profiles SET publisher_hash=?,recovery_hash=?,generation=?,state='active' WHERE id=?", pub, newRecovery, o.Generation, o.ID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO publisher_tokens(verifier,profile_id,generation,status) VALUES(?,?,?,'current')", pub, o.ID, o.Generation); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO recovery_tokens(verifier,profile_id,generation) VALUES(?,?,?)", newRecovery, o.ID, o.Generation); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE recovery_tokens SET consumed=1,next_generation=?,next_publisher_hash=?,next_recovery_hash=? WHERE verifier=? AND profile_id=? AND consumed=0", o.Generation, pub, newRecovery, recovery, o.ID); err != nil {
			return err
		}
		result = s.binding(o)
		return nil
	})
	return result, err
}

func (s *store) status(ctx context.Context, hash string) (publisherStatus, error) {
	var result publisherStatus
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		o, err := authorize(ctx, tx, hash)
		if err != nil {
			return err
		}
		result = publisherStatus{s.binding(o), o.State, o.Revision, o.PublishedAt}
		return nil
	})
	return result, err
}

type removalReceipt struct {
	Removed    bool  `json:"removed"`
	Generation int64 `json:"generation"`
}

func (s *store) remove(ctx context.Context, hash string) (removalReceipt, error) {
	var result removalReceipt
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		var receipt sql.NullInt64
		var status string
		err := tx.QueryRowContext(ctx, "SELECT status,receipt_generation FROM publisher_tokens WHERE verifier=?", hash).Scan(&status, &receipt)
		if err == nil && receipt.Valid && (status == "deleted" || status == "suspended" || status == "moderated") {
			result = removalReceipt{true, receipt.Int64}
			return nil
		}
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		o, err := authorize(ctx, tx, hash)
		if err != nil {
			return err
		}
		if o.Generation == 9223372036854775807 {
			return problem(409, "generation_exhausted", "The profile cannot rotate credentials.")
		}
		next := o.Generation + 1
		if err := clearProjection(ctx, tx, o.ID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE publisher_tokens SET status='deleted',receipt_generation=? WHERE verifier=?", next, hash); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE profiles SET state='removed',publisher_hash=NULL,generation=? WHERE id=?", next, o.ID); err != nil {
			return err
		}
		result = removalReceipt{true, next}
		return nil
	})
	return result, err
}

func (s *store) moderate(ctx context.Context, handle, action string) error {
	if !validHandle(handle) || (action != "suspend" && action != "remove" && action != "restore") {
		return problem(400, "invalid_action", "Use a valid handle and suspend, remove or restore action.")
	}
	return s.transaction(ctx, func(tx *sql.Tx) error {
		var id, generation int64
		var state string
		var blocked bool
		err := tx.QueryRowContext(ctx, "SELECT id,generation,state,operator_blocked FROM profiles WHERE handle=?", handle).Scan(&id, &generation, &state, &blocked)
		if errors.Is(err, sql.ErrNoRows) {
			return problem(404, "not_found", "Profile not found.")
		}
		if err != nil {
			return err
		}
		if action == "restore" {
			if !blocked {
				return nil
			}
			// Restoring admission does not restore data or publication credentials.
			_, err := tx.ExecContext(ctx, "UPDATE profiles SET operator_blocked=0,state='removed' WHERE id=?", id)
			return err
		}
		target, tokenState := "removed", "moderated"
		if action == "suspend" {
			target, tokenState = "suspended", "suspended"
		}
		// Removal must never clear a suspension, including when commands race.
		if blocked && (state == "suspended" || state == target) {
			return nil
		}
		if generation == 9223372036854775807 {
			return problem(409, "generation_exhausted", "The profile cannot rotate credentials.")
		}
		if err := clearProjection(ctx, tx, id); err != nil {
			return err
		}
		// A purge confirms removal only for the credential generation it retired.
		// Replaying that receipt cannot erase a later recovered projection.
		if _, err := tx.ExecContext(ctx, "UPDATE publisher_tokens SET status=?,receipt_generation=? WHERE profile_id=? AND status='current'", tokenState, generation+1, id); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "UPDATE profiles SET state=?,operator_blocked=1,publisher_hash=NULL,generation=? WHERE id=?", target, generation+1, id)
		return err
	})
}

type snapshotReceipt struct {
	Revision    int64  `json:"revision"`
	PublishedAt string `json:"publishedAt"`
}

func (s *store) publish(ctx context.Context, hash string, snap snapshot) (snapshotReceipt, error) {
	var result snapshotReceipt
	digest, err := snap.validate()
	if err != nil {
		return result, err
	}
	err = s.transaction(ctx, func(tx *sql.Tx) error {
		o, err := authorize(ctx, tx, hash)
		if err != nil {
			return err
		}
		if snap.Generation != o.Generation {
			return problem(409, "stale_generation", "Publisher generation is stale. Reconcile profile ownership.")
		}
		if snap.Revision < o.Revision || (snap.Revision == o.Revision && digest != o.ContentHash) {
			return problem(409, "stale_revision", "This revision is stale or differs from the accepted snapshot.")
		}
		if digest == o.ContentHash {
			if _, err := tx.ExecContext(ctx, "UPDATE profiles SET revision=? WHERE id=?", snap.Revision, o.ID); err != nil {
				return err
			}
			result = snapshotReceipt{snap.Revision, o.PublishedAt}
			return nil
		}
		assets := make(map[string]bool)
		if snap.Profile.AvatarAssetID != "" {
			assets[snap.Profile.AvatarAssetID] = true
		}
		for _, e := range snap.Entries {
			if e.CoverAssetID != "" {
				assets[e.CoverAssetID] = true
			}
		}
		for id := range assets {
			var exists int
			if err := tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM assets WHERE profile_id=? AND generation=? AND asset_id=?", o.ID, o.Generation, id).Scan(&exists); err != nil {
				return err
			}
			if exists != 1 {
				return problem(400, "invalid_asset", "A referenced asset has not been uploaded for this profile generation.")
			}
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM entries WHERE profile_id=?", o.ID); err != nil {
			return err
		}
		favorites := make(map[string]bool, len(snap.FavoriteKeys))
		for _, key := range snap.FavoriteKeys {
			favorites[key] = true
		}
		stmt, err := tx.PrepareContext(ctx, "INSERT INTO entries(profile_id,entry_key,title,title_search,type,cover_asset_id,status,rating,favorite) VALUES(?,?,?,?,?,?,?,?,?)")
		if err != nil {
			return err
		}
		defer stmt.Close()
		for _, e := range snap.Entries {
			if _, err := stmt.ExecContext(ctx, o.ID, e.Key, e.Title, strings.ToLower(e.Title), e.Type, e.CoverAssetID, e.Status, e.Rating, favorites[e.Key]); err != nil {
				return err
			}
		}
		now := s.now().UTC()
		if o.PublishedAt != "" {
			previous, err := time.Parse(time.RFC3339Nano, o.PublishedAt)
			if err != nil {
				return err
			}
			if !now.After(previous) {
				now = previous.Add(time.Nanosecond)
			}
		}
		published := now.Format("2006-01-02T15:04:05.000000000Z")
		_, err = tx.ExecContext(ctx, `UPDATE profiles SET revision=?,content_hash=?,published_at=?,display_name=?,display_name_search=?,bio=?,avatar_asset_id=?,share_status=?,share_rating=?,share_favorites=?,entry_count=?,favorite_count=? WHERE id=?`, snap.Revision, digest, published, snap.Profile.DisplayName, strings.ToLower(snap.Profile.DisplayName), snap.Profile.Bio, snap.Profile.AvatarAssetID, snap.Options.ShareStatus, snap.Options.ShareRating, snap.Options.ShareFavorites, len(snap.Entries), len(snap.FavoriteKeys), o.ID)
		if err != nil {
			return err
		}
		result = snapshotReceipt{snap.Revision, published}
		return nil
	})
	return result, err
}
