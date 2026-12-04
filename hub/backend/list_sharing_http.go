package main

import (
	"mime"
	"net/http"
	"net/url"
	"strings"
)

func (a *api) listSharingHTTP(w http.ResponseWriter, r *http.Request) bool {
	path := r.URL.Path
	if strings.HasPrefix(path, "/api/list-publisher/") {
		ip := a.requestIP(r)
		if !a.transport.allow(ip) {
			a.limited(w)
			return true
		}
		if r.Header.Get("Origin") != "" || r.Header.Get("Sec-Fetch-Site") == "cross-site" {
			a.failure(w, problem(403, "server_only", "List publication is a server-to-server operation."))
			return true
		}
		if r.URL.RawQuery != "" {
			a.failure(w, problem(400, "invalid_query", "Publisher endpoints do not accept query parameters."))
			return true
		}
		if path == "/api/list-publisher/register" || path == "/api/list-publisher/recover" {
			if !a.preauth.allow(ip) {
				a.limited(w)
				return true
			}
			if err := requireMethod(w, r, http.MethodPost); err != nil {
				a.failure(w, err)
				return true
			}
			if path == "/api/list-publisher/register" {
				var input listPublisherCreate
				if err := decodeJSON(w, r, 4096, &input); err != nil {
					a.failure(w, err)
					return true
				}
				result, created, err := a.store.createListPublisher(r.Context(), input)
				if err != nil {
					a.failure(w, err)
					return true
				}
				status := 200
				if created {
					status = 201
				}
				jsonResponse(w, status, result)
			} else {
				var input listPublisherRecovery
				if err := decodeJSON(w, r, 4096, &input); err != nil {
					a.failure(w, err)
					return true
				}
				result, err := a.store.recoverListPublisher(r.Context(), input)
				if err != nil {
					a.failure(w, err)
					return true
				}
				jsonResponse(w, 200, result)
			}
			return true
		}
		hash, err := bearer(r)
		if err == nil {
			_, err = a.store.listPublisherStatus(r.Context(), hash)
		}
		if err != nil {
			if !a.preauth.allow(ip) {
				a.limited(w)
			} else {
				a.failure(w, err)
			}
			return true
		}
		if !a.publication.allow(hash) {
			a.limited(w)
			return true
		}
		switch {
		case path == "/api/list-publisher/status":
			if err := requireMethod(w, r, http.MethodGet); err != nil {
				a.failure(w, err)
				return true
			}
			result, err := a.store.listPublisherStatus(r.Context(), hash)
			if err != nil {
				a.failure(w, err)
			} else {
				jsonResponse(w, 200, result)
			}
		case path == "/api/list-publisher/assets":
			if err := requireMethod(w, r, http.MethodPost); err != nil {
				a.failure(w, err)
				return true
			}
			media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
			if err != nil || (media != "image/png" && media != "image/jpeg" && media != "image/gif") {
				a.failure(w, problem(415, "invalid_content_type", "Upload raw PNG, JPEG or GIF bytes."))
				return true
			}
			select {
			case a.images <- struct{}{}:
				defer func() { <-a.images }()
			default:
				a.failure(w, problem(503, "image_busy", "Image processing is busy."))
				return true
			}
			r.Body = http.MaxBytesReader(w, r.Body, maxImageBytes)
			data, err := readBounded(r.Body, maxImageBytes)
			if err != nil {
				a.failure(w, err)
				return true
			}
			asset, err := normalizeImage(data)
			if err != nil {
				a.failure(w, err)
				return true
			}
			id, err := a.store.saveListAsset(r.Context(), hash, asset)
			if err != nil {
				a.failure(w, err)
			} else {
				jsonResponse(w, 200, map[string]string{"assetId": id})
			}
		case strings.HasPrefix(path, "/api/list-publisher/lists/"):
			if err := requireMethod(w, r, http.MethodPut); err != nil {
				a.failure(w, err)
				return true
			}
			select {
			case a.snapshots <- struct{}{}:
				defer func() { <-a.snapshots }()
			default:
				a.failure(w, problem(503, "publication_busy", "List publication is busy."))
				return true
			}
			var input sharedListSnapshot
			if err := decodeJSON(w, r, maxSnapshotBytes, &input); err != nil {
				a.failure(w, err)
				return true
			}
			result, err := a.store.publishList(r.Context(), hash, strings.TrimPrefix(path, "/api/list-publisher/lists/"), input)
			if err != nil {
				a.failure(w, err)
			} else {
				jsonResponse(w, 200, result)
			}
		default:
			a.failure(w, problem(404, "not_found", "Endpoint not found."))
		}
		return true
	}
	if !strings.HasPrefix(path, "/api/public/lists/") {
		return false
	}
	if !a.public.allow(a.requestIP(r)) {
		a.limited(w)
		return true
	}
	if err := requireMethod(w, r, http.MethodGet); err != nil {
		a.failure(w, err)
		return true
	}
	hash, err := bearer(r)
	if err != nil {
		a.failure(w, problem(404, "not_found", "This shared list is unavailable."))
		return true
	}
	parts := strings.Split(strings.TrimPrefix(path, "/api/public/lists/"), "/")
	if len(parts) == 1 {
		values, err := url.ParseQuery(r.URL.RawQuery)
		if err != nil {
			a.failure(w, problem(400, "invalid_query", "Malformed query parameters."))
			return true
		}
		q, err := parseListQuery(values, false)
		if err != nil {
			a.failure(w, err)
			return true
		}
		result, err := a.store.sharedList(r.Context(), parts[0], hash, q)
		if err != nil {
			a.failure(w, err)
		} else {
			jsonResponse(w, 200, result)
		}
	} else if len(parts) == 3 && parts[1] == "assets" && r.URL.RawQuery == "" {
		asset, err := a.store.sharedListAsset(r.Context(), parts[0], hash, parts[2])
		if err != nil {
			a.failure(w, err)
			return true
		}
		w.Header().Set("Content-Type", asset.MIME)
		w.WriteHeader(200)
		_, _ = w.Write(asset.Data)
	} else {
		a.failure(w, problem(404, "not_found", "Endpoint not found."))
	}
	return true
}
