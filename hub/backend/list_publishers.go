package main

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"errors"
	"math"
)

func (s *store) createListPublisher(ctx context.Context, req listPublisherCreate) (listOwner, bool, error) {
	var result listOwner
	pub, err := verifier(req.PublisherToken)
	if err != nil {
		return result, false, err
	}
	recovery, err := verifier(req.RecoveryToken)
	if err != nil {
		return result, false, err
	}
	invite, err := verifier(req.InviteCode)
	if err != nil || pub == recovery || pub == invite || recovery == invite {
		return result, false, problem(400, "invalid_credentials", "Provide an invitation and distinct fresh publication and recovery credentials.")
	}
	created := false
	err = s.transaction(ctx, func(tx *sql.Tx) error {
		var oldPub, oldRecovery string
		var blocked bool
		err := tx.QueryRowContext(ctx, "SELECT id,generation,publisher_hash,recovery_hash,blocked FROM list_publishers WHERE invite_hash=?", invite).Scan(&result.PublisherID, &result.Generation, &oldPub, &oldRecovery, &blocked)
		if err == nil && !blocked && subtle.ConstantTimeCompare([]byte(oldPub), []byte(pub)) == 1 && subtle.ConstantTimeCompare([]byte(oldRecovery), []byte(recovery)) == 1 {
			return nil
		}
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if err == nil {
			return problem(409, "invitation_consumed", "This invitation has already been used.")
		}
		if err := tokenUnused(ctx, tx, pub); err != nil {
			return err
		}
		if err := tokenUnused(ctx, tx, recovery); err != nil {
			return err
		}
		var expiry int64
		var profile, publisher sql.NullInt64
		err = tx.QueryRowContext(ctx, "SELECT expires_at,consumed_profile_id,consumed_list_publisher_id FROM invites WHERE verifier=?", invite).Scan(&expiry, &profile, &publisher)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && (expiry <= s.now().Unix() || profile.Valid || publisher.Valid)) {
			return problem(400, "invalid_invite", "The invitation is invalid, expired or already used.")
		}
		if err != nil {
			return err
		}
		row, err := tx.ExecContext(ctx, "INSERT INTO list_publishers(publisher_hash,recovery_hash,invite_hash) VALUES(?,?,?)", pub, recovery, invite)
		if err != nil {
			return err
		}
		result.PublisherID, err = row.LastInsertId()
		if err != nil {
			return err
		}
		result.Generation = 1
		if _, err = tx.ExecContext(ctx, "INSERT INTO list_publisher_tokens(verifier,publisher_id,generation,kind) VALUES(?,?,1,'publisher'),(?,?,1,'recovery')", pub, result.PublisherID, recovery, result.PublisherID); err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, "UPDATE invites SET consumed_list_publisher_id=? WHERE verifier=?", result.PublisherID, invite); err != nil {
			return err
		}
		created = true
		return nil
	})
	result.Origin = s.origin
	return result, created, err
}

func (s *store) recoverListPublisher(ctx context.Context, req listPublisherRecovery) (listOwner, error) {
	var result listOwner
	pub, err := verifier(req.PublisherToken)
	if err != nil {
		return result, err
	}
	recovery, err := verifier(req.RecoveryToken)
	if err != nil {
		return result, err
	}
	next, err := verifier(req.NewRecoveryToken)
	if err != nil {
		return result, err
	}
	if req.PublisherID < 1 || pub == recovery || pub == next || recovery == next {
		return result, problem(400, "invalid_recovery", "Recovery requires an owner identifier and distinct fresh credentials.")
	}
	err = s.transaction(ctx, func(tx *sql.Tx) error {
		var currentPub, currentRecovery string
		var blocked bool
		err := tx.QueryRowContext(ctx, "SELECT id,generation,publisher_hash,recovery_hash,blocked FROM list_publishers WHERE id=?", req.PublisherID).Scan(&result.PublisherID, &result.Generation, &currentPub, &currentRecovery, &blocked)
		if errors.Is(err, sql.ErrNoRows) {
			return problem(401, "invalid_recovery", "Invalid list-publisher recovery proof.")
		}
		if err != nil {
			return err
		}
		if blocked {
			return problem(403, "publisher_blocked", "This list publisher is blocked.")
		}
		if currentRecovery != recovery {
			var receiptPub, receiptRecovery string
			var receiptGeneration int64
			err = tx.QueryRowContext(ctx, "SELECT next_publisher_hash,next_recovery_hash,next_generation FROM list_publisher_tokens WHERE verifier=? AND publisher_id=? AND kind='recovery' AND consumed=1", recovery, result.PublisherID).Scan(&receiptPub, &receiptRecovery, &receiptGeneration)
			if err == nil && receiptPub == pub && receiptRecovery == next && receiptGeneration == result.Generation && currentPub == pub && currentRecovery == next {
				return nil
			}
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
			return problem(401, "invalid_recovery", "Invalid or retired list-publisher recovery proof.")
		}
		if result.Generation == math.MaxInt64 {
			return problem(409, "generation_exhausted", "Publisher generation exhausted.")
		}
		if err := tokenUnused(ctx, tx, pub); err != nil {
			return err
		}
		if err := tokenUnused(ctx, tx, next); err != nil {
			return err
		}
		oldGeneration := result.Generation
		result.Generation++
		if _, err = tx.ExecContext(ctx, "UPDATE list_publishers SET generation=?,publisher_hash=?,recovery_hash=? WHERE id=?", result.Generation, pub, next, result.PublisherID); err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, "UPDATE list_publisher_tokens SET consumed=1 WHERE publisher_id=? AND generation=?", result.PublisherID, oldGeneration); err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, "UPDATE list_publisher_tokens SET next_publisher_hash=?,next_recovery_hash=?,next_generation=? WHERE verifier=?", pub, next, result.Generation, recovery); err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, "INSERT INTO list_publisher_tokens(verifier,publisher_id,generation,kind) VALUES(?,?,?,'publisher'),(?,?,?,'recovery')", pub, result.PublisherID, result.Generation, next, result.PublisherID, result.Generation); err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, "UPDATE shared_lists SET active=0,read_hash='' WHERE publisher_id=?", result.PublisherID); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "DELETE FROM list_assets WHERE publisher_id=?", result.PublisherID)
		return err
	})
	result.Origin = s.origin
	return result, err
}

func (s *store) moderateListPublisher(ctx context.Context, id int64, action string) error {
	if id < 1 || (action != "suspend" && action != "remove" && action != "restore") {
		return problem(400, "invalid_moderation", "Provide a list publisher identifier and suspend, remove or restore.")
	}
	return s.transaction(ctx, func(tx *sql.Tx) error {
		row, err := tx.ExecContext(ctx, "UPDATE list_publishers SET blocked=? WHERE id=?", action != "restore", id)
		if err != nil {
			return err
		}
		count, err := row.RowsAffected()
		if err != nil {
			return err
		}
		if count != 1 {
			return problem(404, "not_found", "List publisher not found.")
		}
		if action == "restore" {
			return nil
		}
		if _, err = tx.ExecContext(ctx, "UPDATE list_publisher_tokens SET consumed=1 WHERE publisher_id=? AND kind='publisher'", id); err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, "UPDATE shared_lists SET active=0,read_hash='' WHERE publisher_id=?", id); err != nil {
			return err
		}
		if action == "remove" {
			if _, err = tx.ExecContext(ctx, "UPDATE shared_lists SET payload=X'7b7d' WHERE publisher_id=?", id); err != nil {
				return err
			}
			_, err = tx.ExecContext(ctx, "DELETE FROM list_assets WHERE publisher_id=?", id)
		}
		return err
	})
}
