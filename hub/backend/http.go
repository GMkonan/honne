package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"
)

type api struct {
	store             *store
	logger            *slog.Logger
	trustedProxyCIDRs []netip.Prefix
	preauth           *rateLimiter
	transport         *rateLimiter
	publication       *rateLimiter
	public            *rateLimiter
	global            *rateLimiter
	images            chan struct{}
	snapshots         chan struct{}
}

func newAPI(s *store, logger *slog.Logger, trustedProxyCIDRs []netip.Prefix) *api {
	return &api{
		store:             s,
		logger:            logger,
		trustedProxyCIDRs: append([]netip.Prefix(nil), trustedProxyCIDRs...),
		preauth:           newRateLimiter(30, 4096),
		transport:         newRateLimiter(1200, 4096),
		publication:       newRateLimiter(240, 8192),
		public:            newRateLimiter(300, 8192),
		global:            newRateLimiter(10000, 1),
		images:            make(chan struct{}, 2),
		snapshots:         make(chan struct{}, 2),
	}
}

func jsonResponse(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func (a *api) failure(w http.ResponseWriter, err error) {
	var known *apiError
	if errors.As(err, &known) {
		jsonResponse(w, known.Status, struct {
			Error string `json:"error"`
			Code  string `json:"code"`
		}{known.Message, known.Code})
		return
	}
	// Do not log database errors: driver messages can contain supplied values.
	a.logger.Error("hub_request_failed")
	jsonResponse(w, 500, map[string]string{"error": "The hub could not complete this request.", "code": "internal_error"})
}

func requireMethod(w http.ResponseWriter, r *http.Request, method string) error {
	if r.Method == method {
		return nil
	}
	w.Header().Set("Allow", method)
	return problem(405, "method_not_allowed", "This method is not supported.")
}

func validateJSONValue(decoder *json.Decoder, depth int) error {
	if depth > 32 {
		return errors.New("JSON nesting exceeds limit")
	}
	token, err := decoder.Token()
	if err != nil {
		return err
	}
	delim, composite := token.(json.Delim)
	if !composite {
		return nil
	}
	switch delim {
	case '{':
		keys := make(map[string]bool)
		for decoder.More() {
			token, err := decoder.Token()
			if err != nil {
				return err
			}
			key, ok := token.(string)
			if !ok || keys[key] {
				return errors.New("duplicate JSON property")
			}
			keys[key] = true
			if err := validateJSONValue(decoder, depth+1); err != nil {
				return err
			}
		}
	case '[':
		for decoder.More() {
			if err := validateJSONValue(decoder, depth+1); err != nil {
				return err
			}
		}
	default:
		return errors.New("unexpected JSON delimiter")
	}
	_, err = decoder.Token()
	return err
}

func decodeJSON(w http.ResponseWriter, r *http.Request, limit int64, value any) error {
	media, params, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || media != "application/json" || (params["charset"] != "" && !strings.EqualFold(params["charset"], "utf-8")) {
		return problem(415, "invalid_content_type", "Use application/json with UTF-8 encoding.")
	}
	r.Body = http.MaxBytesReader(w, r.Body, limit)
	body, err := readBounded(r.Body, limit)
	if err != nil {
		return err
	}
	if !utf8.Valid(body) {
		return problem(400, "invalid_json", "JSON must contain valid UTF-8 text.")
	}
	tokens := json.NewDecoder(bytes.NewReader(body))
	tokens.UseNumber()
	if err := validateJSONValue(tokens, 0); err != nil {
		return problem(400, "invalid_json", "Provide one bounded JSON object without duplicate properties.")
	}
	if _, err := tokens.Token(); !errors.Is(err, io.EOF) {
		return problem(400, "invalid_json", "Provide exactly one JSON object.")
	}
	if len(bytes.TrimSpace(body)) == 0 || bytes.TrimSpace(body)[0] != '{' {
		return problem(400, "invalid_json", "Provide a JSON object.")
	}
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(value); err != nil {
		return problem(400, "invalid_json", "JSON contains unknown fields or invalid values.")
	}
	return nil
}

func bearer(r *http.Request) (string, error) {
	values := r.Header.Values("Authorization")
	if len(values) != 1 {
		return "", problem(401, "unauthorized", "A valid Bearer publication credential is required.")
	}
	parts := strings.Split(values[0], " ")
	if len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") {
		return "", problem(401, "unauthorized", "A valid Bearer publication credential is required.")
	}
	return verifier(parts[1])
}

func (a *api) requestIP(r *http.Request) string {
	peer, err := netip.ParseAddrPort(r.RemoteAddr)
	if err != nil {
		return "unknown"
	}
	ip := peer.Addr().Unmap().WithZone("")
	for _, prefix := range a.trustedProxyCIDRs {
		if !prefix.Contains(ip) {
			continue
		}
		// Only the immediate trusted proxy may supply one unambiguous client address.
		values := r.Header.Values("X-Real-IP")
		if len(values) == 1 {
			forwarded, err := netip.ParseAddr(values[0])
			if err == nil && forwarded.Zone() == "" {
				return forwarded.Unmap().String()
			}
		}
		break
	}
	return ip.String()
}

func (a *api) limited(w http.ResponseWriter) {
	w.Header().Set("Retry-After", "60")
	a.failure(w, problem(429, "rate_limited", "Request limit reached. Retry after one minute."))
}

func (a *api) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
	if len(r.URL.RequestURI()) > 8192 || len(r.URL.RawQuery) > 4096 {
		a.failure(w, problem(414, "query_too_long", "The request URL is too long."))
		return
	}
	if !a.global.allow("global") {
		a.limited(w)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
	defer cancel()
	r = r.WithContext(ctx)
	path := r.URL.Path
	if path == "/api/health" {
		if err := requireMethod(w, r, http.MethodGet); err != nil {
			a.failure(w, err)
			return
		}
		if err := a.store.db.PingContext(ctx); err != nil {
			a.failure(w, err)
			return
		}
		jsonResponse(w, 200, map[string]string{"status": "ok"})
		return
	}
	if a.listSharingHTTP(w, r) {
		return
	}
	if strings.HasPrefix(path, "/api/publisher/") {
		ip := a.requestIP(r)
		if !a.transport.allow(ip) {
			a.limited(w)
			return
		}
		// Browser requests cannot use this server-to-server API as a CSRF surface.
		if r.Header.Get("Origin") != "" || r.Header.Get("Sec-Fetch-Site") == "cross-site" {
			a.failure(w, problem(403, "server_only", "Publication requests must originate from the private backend."))
			return
		}
		if r.URL.RawQuery != "" {
			a.failure(w, problem(400, "invalid_query", "Publisher endpoints do not accept query parameters."))
			return
		}
		if path == "/api/publisher/profiles" || path == "/api/publisher/recover" {
			if !a.preauth.allow(ip) {
				a.limited(w)
				return
			}
			a.ownership(w, r)
			return
		}
		hash, err := bearer(r)
		if err != nil {
			if !a.preauth.allow(ip) {
				a.limited(w)
			} else {
				a.failure(w, err)
			}
			return
		}
		if path == "/api/publisher/profile" && r.Method == http.MethodDelete {
			// A retired token may retrieve its immutable deletion receipt, never act on a new binding.
			if !a.preauth.allow(ip) {
				a.limited(w)
				return
			}
			a.publisher(w, r, hash)
			return
		}
		// Check authority before accepting image/JSON work, then recheck in the write transaction.
		if _, err := a.store.status(ctx, hash); err != nil {
			if !a.preauth.allow(ip) {
				a.limited(w)
			} else {
				a.failure(w, err)
			}
			return
		}
		if !a.publication.allow(hash) {
			a.limited(w)
			return
		}
		a.publisher(w, r, hash)
		return
	}
	if strings.HasPrefix(path, "/api/public/") {
		if !a.public.allow(a.requestIP(r)) {
			a.limited(w)
			return
		}
		if err := requireMethod(w, r, http.MethodGet); err != nil {
			a.failure(w, err)
			return
		}
		a.publicRead(w, r)
		return
	}
	a.failure(w, problem(404, "not_found", "Endpoint not found."))
}

func (a *api) ownership(w http.ResponseWriter, r *http.Request) {
	if err := requireMethod(w, r, http.MethodPost); err != nil {
		a.failure(w, err)
		return
	}
	if r.URL.Path == "/api/publisher/profiles" {
		var req createRequest
		if err := decodeJSON(w, r, 4096, &req); err != nil {
			a.failure(w, err)
			return
		}
		result, created, err := a.store.create(r.Context(), req)
		if err != nil {
			a.failure(w, err)
			return
		}
		status := 200
		if created {
			status = 201
		}
		jsonResponse(w, status, result)
		return
	}
	var req recoverRequest
	if err := decodeJSON(w, r, 4096, &req); err != nil {
		a.failure(w, err)
		return
	}
	result, err := a.store.recover(r.Context(), req)
	if err != nil {
		a.failure(w, err)
		return
	}
	jsonResponse(w, 200, result)
}

func (a *api) publisher(w http.ResponseWriter, r *http.Request, hash string) {
	switch r.URL.Path {
	case "/api/publisher/status":
		if err := requireMethod(w, r, http.MethodGet); err != nil {
			a.failure(w, err)
			return
		}
		result, err := a.store.status(r.Context(), hash)
		if err != nil {
			a.failure(w, err)
			return
		}
		jsonResponse(w, 200, result)
	case "/api/publisher/snapshot":
		if err := requireMethod(w, r, http.MethodPut); err != nil {
			a.failure(w, err)
			return
		}
		select {
		case a.snapshots <- struct{}{}:
			defer func() { <-a.snapshots }()
		default:
			w.Header().Set("Retry-After", "2")
			a.failure(w, problem(503, "publication_busy", "Snapshot processing is busy. Retry shortly."))
			return
		}
		var req snapshot
		if err := decodeJSON(w, r, maxSnapshotBytes, &req); err != nil {
			a.failure(w, err)
			return
		}
		result, err := a.store.publish(r.Context(), hash, req)
		if err != nil {
			a.failure(w, err)
			return
		}
		jsonResponse(w, 200, result)
	case "/api/publisher/profile":
		if err := requireMethod(w, r, http.MethodDelete); err != nil {
			a.failure(w, err)
			return
		}
		if r.ContentLength > 0 || len(r.TransferEncoding) > 0 {
			a.failure(w, problem(400, "invalid_body", "Deletion does not accept a body."))
			return
		}
		result, err := a.store.remove(r.Context(), hash)
		if err != nil {
			a.failure(w, err)
			return
		}
		jsonResponse(w, 200, result)
	case "/api/publisher/assets":
		if err := requireMethod(w, r, http.MethodPost); err != nil {
			a.failure(w, err)
			return
		}
		media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if err != nil || (media != "image/png" && media != "image/jpeg" && media != "image/gif") {
			a.failure(w, problem(415, "invalid_content_type", "Upload raw PNG, JPEG or GIF bytes."))
			return
		}
		select {
		case a.images <- struct{}{}:
			defer func() { <-a.images }()
		default:
			w.Header().Set("Retry-After", "2")
			a.failure(w, problem(503, "image_busy", "Image processing is busy. Retry shortly."))
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, maxImageBytes)
		data, err := readBounded(r.Body, maxImageBytes)
		if err != nil {
			a.failure(w, err)
			return
		}
		asset, err := normalizeImage(data)
		if err != nil {
			a.failure(w, err)
			return
		}
		id, err := a.store.saveAsset(r.Context(), hash, asset)
		if err != nil {
			a.failure(w, err)
			return
		}
		jsonResponse(w, 200, map[string]string{"assetId": id})
	default:
		a.failure(w, problem(404, "not_found", "Endpoint not found."))
	}
}

func (a *api) publicRead(w http.ResponseWriter, r *http.Request) {
	values, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		a.failure(w, problem(400, "invalid_query", "Malformed query parameters."))
		return
	}
	if r.URL.Path == "/api/public/profiles" {
		q, err := parseListQuery(values, false)
		if err != nil {
			a.failure(w, err)
			return
		}
		result, err := a.store.profiles(r.Context(), q)
		if err != nil {
			a.failure(w, err)
			return
		}
		jsonResponse(w, 200, result)
		return
	}
	parts := strings.Split(strings.TrimPrefix(r.URL.Path, "/api/public/profiles/"), "/")
	if !strings.HasPrefix(r.URL.Path, "/api/public/profiles/") || len(parts) == 0 || !validHandle(parts[0]) {
		a.failure(w, problem(404, "not_found", "Profile not found."))
		return
	}
	switch {
	case len(parts) == 1:
		if len(values) != 0 {
			a.failure(w, problem(400, "invalid_query", "This endpoint does not accept query parameters."))
			return
		}
		result, err := a.store.profile(r.Context(), parts[0])
		if err != nil {
			a.failure(w, err)
			return
		}
		jsonResponse(w, 200, result)
	case len(parts) == 2 && parts[1] == "entries":
		q, err := parseListQuery(values, true)
		if err != nil {
			a.failure(w, err)
			return
		}
		result, err := a.store.entries(r.Context(), parts[0], q)
		if err != nil {
			a.failure(w, err)
			return
		}
		jsonResponse(w, 200, result)
	case len(parts) == 3 && parts[1] == "assets":
		if len(values) != 0 {
			a.failure(w, problem(400, "invalid_query", "This endpoint does not accept query parameters."))
			return
		}
		asset, err := a.store.readAsset(r.Context(), parts[0], parts[2])
		if err != nil {
			a.failure(w, err)
			return
		}
		w.Header().Set("Content-Type", asset.MIME)
		w.Header().Set("Content-Disposition", "inline")
		w.WriteHeader(200)
		_, _ = w.Write(asset.Data)
	default:
		a.failure(w, problem(404, "not_found", "Endpoint not found."))
	}
}
