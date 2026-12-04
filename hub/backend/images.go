package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"image"
	"image/draw"
	_ "image/gif"
	"image/jpeg"
	"image/png"
	"io"
	"net/http"
	"time"
)

type limitedImageWriter struct{ bytes.Buffer }

func (w *limitedImageWriter) Write(p []byte) (int, error) {
	if w.Len()+len(p) > maxImageBytes {
		return 0, problem(413, "image_too_large", "The normalized image exceeds 2 MiB.")
	}
	return w.Buffer.Write(p)
}

type normalizedImage struct {
	ID   string
	MIME string
	Data []byte
}

func normalizeImage(data []byte) (normalizedImage, error) {
	var result normalizedImage
	if len(data) == 0 || len(data) > maxImageBytes {
		return result, problem(413, "image_too_large", "Images must be at most 2 MiB.")
	}
	config, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return result, problem(400, "invalid_image", "Upload a valid PNG, JPEG or GIF image.")
	}
	if format != "png" && format != "jpeg" && format != "gif" {
		return result, problem(415, "invalid_image", "Only PNG, JPEG and GIF images are supported.")
	}
	if config.Width < 1 || config.Height < 1 || config.Width > 4096 || config.Height > 4096 || int64(config.Width)*int64(config.Height) > 4_000_000 {
		return result, problem(400, "invalid_dimensions", "Images must be at most 4096 pixels per dimension and 4 million pixels.")
	}
	decoded, decodedFormat, err := image.Decode(bytes.NewReader(data))
	if err != nil || format != decodedFormat {
		return result, problem(400, "invalid_image", "The image cannot be decoded safely.")
	}
	bounds := decoded.Bounds()
	canvasBounds := image.Rect(0, 0, config.Width, config.Height)
	if format == "gif" && bounds != canvasBounds {
		if !bounds.In(canvasBounds) {
			return result, problem(400, "invalid_image", "Inconsistent image dimensions.")
		}
		canvas := image.NewNRGBA(canvasBounds)
		draw.Draw(canvas, bounds, decoded, bounds.Min, draw.Src)
		decoded = canvas
	} else if bounds != canvasBounds {
		return result, problem(400, "invalid_image", "Inconsistent image dimensions.")
	}
	var output limitedImageWriter
	if format == "jpeg" {
		err = jpeg.Encode(&output, decoded, &jpeg.Options{Quality: 85})
		result.MIME = "image/jpeg"
	} else {
		err = png.Encode(&output, decoded)
		result.MIME = "image/png"
	}
	if err != nil {
		var known *apiError
		if errors.As(err, &known) {
			return result, known
		}
		return result, problem(400, "invalid_image", "The image could not be normalized.")
	}
	result.Data = output.Bytes()
	digest := sha256.Sum256(result.Data)
	result.ID = hex.EncodeToString(digest[:])
	return result, nil
}

func (s *store) saveAsset(ctx context.Context, hash string, asset normalizedImage) (string, error) {
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		o, err := authorize(ctx, tx, hash)
		if err != nil {
			return err
		}
		var count int
		if err := tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM assets WHERE profile_id=? AND generation=? AND asset_id=?", o.ID, o.Generation, asset.ID).Scan(&count); err != nil {
			return err
		}
		if count != 0 {
			return nil
		}
		// Staged images remain private; expire unreferenced staging without touching the live projection.
		_, err = tx.ExecContext(ctx, `DELETE FROM assets WHERE profile_id=? AND created_at<?
 AND asset_id NOT IN (SELECT avatar_asset_id FROM profiles WHERE id=?)
 AND asset_id NOT IN (SELECT cover_asset_id FROM entries WHERE profile_id=?)`, o.ID, s.now().Add(-24*time.Hour).Unix(), o.ID, o.ID)
		if err != nil {
			return err
		}
		var total int64
		if err := tx.QueryRowContext(ctx, "SELECT COUNT(*),COALESCE(SUM(length(data)),0) FROM assets WHERE profile_id=?", o.ID).Scan(&count, &total); err != nil {
			return err
		}
		if count >= maxAssets || total+int64(len(asset.Data)) > maxAssetBytes {
			return problem(413, "asset_quota", "This profile has reached its image storage quota.")
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO assets(profile_id,generation,asset_id,mime,data,created_at) VALUES(?,?,?,?,?,?)", o.ID, o.Generation, asset.ID, asset.MIME, asset.Data, s.now().Unix())
		return err
	})
	return asset.ID, err
}

func (s *store) readAsset(ctx context.Context, handle, id string) (normalizedImage, error) {
	var result normalizedImage
	if !validHandle(handle) || !hexPattern.MatchString(id) {
		return result, problem(404, "not_found", "Image not found.")
	}
	err := s.db.QueryRowContext(ctx, `SELECT a.asset_id,a.mime,a.data FROM assets a JOIN profiles p ON p.id=a.profile_id AND p.generation=a.generation
 WHERE p.handle=? AND p.state='active' AND p.operator_blocked=0 AND p.published_at<>'' AND a.asset_id=?
 AND (p.avatar_asset_id=a.asset_id OR EXISTS(SELECT 1 FROM entries e WHERE e.profile_id=p.id AND e.cover_asset_id=a.asset_id))`, handle, id).Scan(&result.ID, &result.MIME, &result.Data)
	if errors.Is(err, sql.ErrNoRows) {
		return result, problem(404, "not_found", "Image not found.")
	}
	return result, err
}

func readBounded(reader io.Reader, limit int64) ([]byte, error) {
	data, err := io.ReadAll(io.LimitReader(reader, limit+1))
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		return nil, problem(413, "body_too_large", "The request body exceeds its size limit.")
	}
	if err != nil {
		return nil, problem(400, "invalid_body", "The request body could not be read.")
	}
	if int64(len(data)) > limit {
		return nil, problem(413, "body_too_large", "The request body exceeds its size limit.")
	}
	return data, nil
}
