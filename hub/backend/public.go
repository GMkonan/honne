package main

import (
	"context"
	"database/sql"
	"errors"
	"net/url"
	"strconv"
	"strings"
)

type listQuery struct {
	Page      int
	PageSize  int
	Search    string
	Type      string
	Status    string
	Favorites bool
}

func parseListQuery(values url.Values, entries bool) (listQuery, error) {
	q := listQuery{Page: 1, PageSize: 12}
	if entries {
		q.PageSize = 24
	}
	for key, items := range values {
		if len(items) != 1 {
			return q, problem(400, "invalid_query", "Query parameters must not be repeated.")
		}
		switch key {
		case "q", "page", "pageSize":
		case "type", "status", "favorites":
			if !entries {
				return q, problem(400, "invalid_query", "Unsupported query parameter.")
			}
		default:
			return q, problem(400, "invalid_query", "Unsupported query parameter.")
		}
	}
	if value, ok := values["page"]; ok {
		n, err := strconv.Atoi(value[0])
		if err != nil || n < 1 || n > 10000 {
			return q, problem(400, "invalid_page", "Page must be between 1 and 10000.")
		}
		q.Page = n
	}
	if value, ok := values["pageSize"]; ok {
		n, err := strconv.Atoi(value[0])
		if err != nil || n < 1 || n > 48 {
			return q, problem(400, "invalid_page_size", "Page size must be between 1 and 48.")
		}
		q.PageSize = n
	}
	q.Search = strings.TrimSpace(values.Get("q"))
	if !boundedText(q.Search, 0, 200) {
		return q, problem(400, "invalid_search", "Search must be at most 200 characters.")
	}
	q.Type, q.Status = values.Get("type"), values.Get("status")
	if q.Type != "" && !validType(q.Type) {
		return q, problem(400, "invalid_type", "Unknown collection type.")
	}
	if q.Status != "" && !validStatus(q.Status) {
		return q, problem(400, "invalid_status", "Unknown collection status.")
	}
	if value, ok := values["favorites"]; ok {
		if value[0] != "true" && value[0] != "false" {
			return q, problem(400, "invalid_favorites", "Favorites must be true or false.")
		}
		q.Favorites = value[0] == "true"
	}
	return q, nil
}

func searchPattern(search string) string {
	escape := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return "%" + escape.Replace(strings.ToLower(search)) + "%"
}

type profileList struct {
	Profiles []summary `json:"profiles"`
	Total    int       `json:"total"`
	Page     int       `json:"page"`
	PageSize int       `json:"pageSize"`
}

func (s *store) profiles(ctx context.Context, q listQuery) (profileList, error) {
	result := profileList{Profiles: []summary{}, Page: q.Page, PageSize: q.PageSize}
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		where := `state='active' AND operator_blocked=0 AND published_at<>'' AND (handle LIKE ? ESCAPE '\' OR display_name_search LIKE ? ESCAPE '\')`
		pattern := searchPattern(q.Search)
		if err := tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM profiles WHERE "+where, pattern, pattern).Scan(&result.Total); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT handle,display_name,bio,avatar_asset_id,entry_count,favorite_count,published_at FROM profiles WHERE `+where+` ORDER BY published_at DESC,handle LIMIT ? OFFSET ?`, pattern, pattern, q.PageSize, (q.Page-1)*q.PageSize)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var item summary
			var avatar string
			if err := rows.Scan(&item.Handle, &item.DisplayName, &item.Bio, &avatar, &item.EntryCount, &item.FavoriteCount, &item.PublishedAt); err != nil {
				return err
			}
			item.AvatarURL = assetURL(item.Handle, avatar)
			result.Profiles = append(result.Profiles, item)
		}
		return rows.Err()
	})
	return result, err
}

func readPublicProfile(ctx context.Context, tx *sql.Tx, handle string) (publicProfile, int64, error) {
	var result publicProfile
	var id int64
	var avatar string
	if !validHandle(handle) {
		return result, id, problem(404, "not_found", "Profile not found.")
	}
	err := tx.QueryRowContext(ctx, `SELECT id,handle,display_name,bio,avatar_asset_id,entry_count,favorite_count,published_at,share_status,share_rating,share_favorites
 FROM profiles WHERE handle=? AND state='active' AND operator_blocked=0 AND published_at<>''`, handle).
		Scan(&id, &result.Handle, &result.DisplayName, &result.Bio, &avatar, &result.EntryCount, &result.FavoriteCount, &result.PublishedAt, &result.ShareStatus, &result.ShareRating, &result.ShareFavorites)
	if errors.Is(err, sql.ErrNoRows) {
		return result, id, problem(404, "not_found", "Profile not found.")
	}
	result.AvatarURL = assetURL(handle, avatar)
	return result, id, err
}

func (s *store) profile(ctx context.Context, handle string) (publicProfile, error) {
	var result publicProfile
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		var err error
		result, _, err = readPublicProfile(ctx, tx, handle)
		return err
	})
	return result, err
}

type entryList struct {
	Entries  []publicEntry `json:"entries"`
	Total    int           `json:"total"`
	Page     int           `json:"page"`
	PageSize int           `json:"pageSize"`
}

func (s *store) entries(ctx context.Context, handle string, q listQuery) (entryList, error) {
	result := entryList{Entries: []publicEntry{}, Page: q.Page, PageSize: q.PageSize}
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		profile, id, err := readPublicProfile(ctx, tx, handle)
		if err != nil {
			return err
		}
		if q.Status != "" && !profile.ShareStatus || q.Favorites && !profile.ShareFavorites {
			return problem(400, "field_not_shared", "This profile does not share the requested filter.")
		}
		where := `profile_id=? AND title_search LIKE ? ESCAPE '\'`
		args := []any{id, searchPattern(q.Search)}
		if q.Type != "" {
			where += " AND type=?"
			args = append(args, q.Type)
		}
		if q.Status != "" {
			where += " AND status=?"
			args = append(args, q.Status)
		}
		if q.Favorites {
			where += " AND favorite=1"
		}
		if err := tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM entries WHERE "+where, args...).Scan(&result.Total); err != nil {
			return err
		}
		args = append(args, q.PageSize, (q.Page-1)*q.PageSize)
		rows, err := tx.QueryContext(ctx, "SELECT entry_key,title,type,cover_asset_id,status,rating,favorite FROM entries WHERE "+where+" ORDER BY title_search,entry_key LIMIT ? OFFSET ?", args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var item publicEntry
			var cover string
			var rating sql.NullInt64
			if err := rows.Scan(&item.Key, &item.Title, &item.Type, &cover, &item.Status, &rating, &item.Favorite); err != nil {
				return err
			}
			item.CoverURL = assetURL(handle, cover)
			if profile.ShareRating && rating.Valid {
				n := int(rating.Int64)
				item.Rating = &n
			}
			if !profile.ShareStatus {
				item.Status = ""
			}
			if !profile.ShareFavorites {
				item.Favorite = false
			}
			result.Entries = append(result.Entries, item)
		}
		return rows.Err()
	})
	return result, err
}
