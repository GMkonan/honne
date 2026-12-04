package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

var proxyRateCases = []struct {
	name          string
	method        string
	path          string
	allowedStatus int
	limiter       func(*api) *rateLimiter
}{
	{"public", http.MethodGet, "/api/public/profiles", 200, func(a *api) *rateLimiter { return a.public }},
	{"preauth", http.MethodPost, "/api/publisher/profiles", 400, func(a *api) *rateLimiter { return a.preauth }},
	{"transport", http.MethodGet, "/api/publisher/status", 401, func(a *api) *rateLimiter { return a.transport }},
}

func proxyFixture(t *testing.T, cidrs string) *hubFixture {
	t.Helper()
	c, err := loadConfig(func(key string) string {
		switch key {
		case "PUBLIC_ORIGIN":
			return "https://community.example"
		case "TRUSTED_PROXY_CIDRS":
			return cidrs
		}
		return ""
	})
	if err != nil {
		t.Fatal(err)
	}
	f := fixture(t)
	f.api = newAPI(f.store, f.api.logger, c.TrustedProxyCIDRs)
	for _, limiter := range []*rateLimiter{f.api.global, f.api.public, f.api.transport, f.api.preauth, f.api.publication} {
		limiter.now = func() time.Time { return f.now }
	}
	return f
}

func proxyRequest(t *testing.T, a *api, method, path, peer string, headers http.Header, want int) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(method, path, nil)
	if method == http.MethodPost {
		r = httptest.NewRequest(method, path, strings.NewReader("{"))
		r.Header.Set("Content-Type", "application/json")
	}
	r.RemoteAddr = peer
	for name, values := range headers {
		for _, value := range values {
			r.Header.Add(name, value)
		}
	}
	w := httptest.NewRecorder()
	a.ServeHTTP(w, r)
	if w.Code != want {
		t.Fatalf("%s %s from %s: status %d, want %d: %s", method, path, peer, w.Code, want, w.Body.String())
	}
	if want == http.StatusTooManyRequests && w.Header().Get("Retry-After") != "60" {
		t.Fatal("rate-limited response omitted its retry delay")
	}
	return w
}

func TestTrustedProxyRateLimitsIsolateVisitors(t *testing.T) {
	for _, tc := range proxyRateCases {
		t.Run(tc.name, func(t *testing.T) {
			f := proxyFixture(t, "172.30.174.2/32")
			tc.limiter(f.api).limit = 2
			proxyRequest(t, f.api, tc.method, tc.path, "[::ffff:172.30.174.2]:41000", http.Header{
				"X-Real-IP":       {"::ffff:198.51.100.10"},
				"X-Forwarded-For": {"203.0.113.1"},
			}, tc.allowedStatus)
			proxyRequest(t, f.api, tc.method, tc.path, "172.30.174.2:41001", http.Header{
				"X-Real-IP":       {"198.51.100.10"},
				"X-Forwarded-For": {"203.0.113.2"},
			}, tc.allowedStatus)
			proxyRequest(t, f.api, tc.method, tc.path, "172.30.174.2:41002", http.Header{
				"X-Real-IP":       {"198.51.100.10"},
				"X-Forwarded-For": {"203.0.113.3"},
				"Client-IP":       {"203.0.113.4"},
			}, http.StatusTooManyRequests)
			proxyRequest(t, f.api, tc.method, tc.path, "172.30.174.2:41003", http.Header{
				"X-Real-IP":       {"198.51.100.11"},
				"X-Forwarded-For": {"198.51.100.10"},
				"Client-IP":       {"198.51.100.10"},
			}, tc.allowedStatus)
		})
	}
}

func TestUntrustedPeersCannotChooseRateLimitIdentities(t *testing.T) {
	for _, trust := range []struct {
		name  string
		cidrs string
	}{
		{"default_no_trust", ""},
		{"different_peer_in_proxy_subnet", "172.30.174.2/32"},
	} {
		t.Run(trust.name, func(t *testing.T) {
			for _, tc := range proxyRateCases {
				t.Run(tc.name, func(t *testing.T) {
					f := proxyFixture(t, trust.cidrs)
					tc.limiter(f.api).limit = 2
					proxyRequest(t, f.api, tc.method, tc.path, "172.30.174.3:42000", http.Header{
						"X-Real-IP":       {"198.51.100.10"},
						"X-Forwarded-For": {"198.51.100.10"},
						"Client-IP":       {"198.51.100.10"},
					}, tc.allowedStatus)
					proxyRequest(t, f.api, tc.method, tc.path, "[::ffff:172.30.174.3]:42001", http.Header{
						"X-Real-IP":       {"198.51.100.11"},
						"X-Forwarded-For": {"198.51.100.11"},
						"Client-IP":       {"198.51.100.11"},
					}, tc.allowedStatus)
					proxyRequest(t, f.api, tc.method, tc.path, "172.30.174.3:42002", http.Header{
						"X-Real-IP":       {"198.51.100.12"},
						"X-Forwarded-For": {"198.51.100.12"},
						"Client-IP":       {"198.51.100.12"},
					}, http.StatusTooManyRequests)
					proxyRequest(t, f.api, tc.method, tc.path, "198.51.100.10:42003", nil, tc.allowedStatus)
					if trust.cidrs != "" {
						proxyRequest(t, f.api, tc.method, tc.path, "172.30.174.2:42004", http.Header{
							"X-Real-IP": {"198.51.100.10"},
						}, tc.allowedStatus)
					}
				})
			}
		})
	}
}

func TestAmbiguousProxyHeadersFallBackToPeerRateLimit(t *testing.T) {
	for _, invalid := range []struct {
		name   string
		values []string
	}{
		{"missing", nil},
		{"empty", []string{""}},
		{"malformed", []string{"not-an-ip"}},
		{"address_with_port", []string{"198.51.100.10:1234"}},
		{"bracketed_address", []string{"[2001:db8::10]"}},
		{"zoned_address", []string{"fe80::1%eth0"}},
		{"comma_list", []string{"198.51.100.10, 198.51.100.11"}},
		{"duplicate_fields", []string{"198.51.100.10", "198.51.100.11"}},
		{"identical_fields", []string{"198.51.100.10", "198.51.100.10"}},
	} {
		t.Run(invalid.name, func(t *testing.T) {
			for _, tc := range proxyRateCases {
				t.Run(tc.name, func(t *testing.T) {
					f := proxyFixture(t, "172.30.174.2/32")
					tc.limiter(f.api).limit = 2
					proxyRequest(t, f.api, tc.method, tc.path, "172.30.174.2:43000", http.Header{
						"X-Real-IP": {"172.30.174.2"},
					}, tc.allowedStatus)
					headers := http.Header{
						"X-Real-IP":       invalid.values,
						"X-Forwarded-For": {"198.51.100.10"},
						"Client-IP":       {"198.51.100.10"},
					}
					proxyRequest(t, f.api, tc.method, tc.path, "172.30.174.2:43001", headers, tc.allowedStatus)
					proxyRequest(t, f.api, tc.method, tc.path, "172.30.174.2:43002", nil, http.StatusTooManyRequests)
					proxyRequest(t, f.api, tc.method, tc.path, "172.30.174.2:43003", headers, http.StatusTooManyRequests)
					proxyRequest(t, f.api, tc.method, tc.path, "172.30.174.2:43004", http.Header{
						"X-Real-IP":       {"198.51.100.11"},
						"X-Forwarded-For": {"172.30.174.2"},
						"Client-IP":       {"172.30.174.2"},
					}, tc.allowedStatus)
				})
			}
		})
	}
}

func TestTrustedProxyCIDRsAndIPv6ClientsAreCanonical(t *testing.T) {
	for _, tc := range []struct {
		name  string
		cidrs string
		peer  string
	}{
		{"ipv6_prefix_in_list", "172.30.174.2/32,2001:db8:ffff::1234/64", "[2001:db8:ffff::2]:44000"},
		{"mapped_ipv4_prefix", "::ffff:172.30.174.2/128", "172.30.174.2:44000"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := proxyFixture(t, tc.cidrs)
			f.api.public.limit = 2
			for _, address := range []string{"2001:0db8:0001:0000:0000:0000:0000:0001", "2001:db8:1::1"} {
				proxyRequest(t, f.api, http.MethodGet, "/api/public/profiles", tc.peer, http.Header{
					"X-Real-IP": {address},
				}, 200)
			}
			proxyRequest(t, f.api, http.MethodGet, "/api/public/profiles", tc.peer, http.Header{
				"X-Real-IP": {"2001:db8:1::1"},
			}, http.StatusTooManyRequests)
			proxyRequest(t, f.api, http.MethodGet, "/api/public/profiles", tc.peer, http.Header{
				"X-Real-IP": {"2001:db8:1::2"},
			}, 200)
		})
	}
}

func TestProxyAttributionPreservesGlobalAndCredentialLimits(t *testing.T) {
	t.Run("global", func(t *testing.T) {
		f := proxyFixture(t, "172.30.174.2/32")
		f.api.global.limit = 2
		for i, address := range []string{"198.51.100.10", "198.51.100.11", "198.51.100.12"} {
			want := 200
			if i == 2 {
				want = http.StatusTooManyRequests
			}
			proxyRequest(t, f.api, http.MethodGet, "/api/public/profiles", "172.30.174.2:45000", http.Header{
				"X-Real-IP": {address},
			}, want)
		}
	})
	t.Run("credential", func(t *testing.T) {
		f := proxyFixture(t, "172.30.174.2/32")
		f.create("proxy-owner-one", 1, 2)
		f.create("proxy-owner-two", 3, 4)
		f.api.publication.limit = 1
		proxyRequest(t, f.api, http.MethodGet, "/api/publisher/status", "172.30.174.2:45001", http.Header{
			"X-Real-IP":     {"198.51.100.10"},
			"Authorization": {"Bearer " + credential(1)},
		}, 200)
		proxyRequest(t, f.api, http.MethodGet, "/api/publisher/status", "172.30.174.2:45002", http.Header{
			"X-Real-IP":     {"198.51.100.11"},
			"Authorization": {"Bearer " + credential(1)},
		}, http.StatusTooManyRequests)
		proxyRequest(t, f.api, http.MethodGet, "/api/publisher/status", "172.30.174.2:45003", http.Header{
			"X-Real-IP":     {"198.51.100.11"},
			"Authorization": {"Bearer " + credential(3)},
		}, 200)
	})
}

func TestTrustedProxyConfigurationRejectsMalformedEntries(t *testing.T) {
	for _, raw := range []string{
		"172.30.174.2", "172.30.174.2/33", "2001:db8::1/129", "fe80::1%eth0/128", "proxy.example/32",
		",172.30.174.2/32", "172.30.174.2/32,", "172.30.174.2/32,,::1/128", ",", " ",
		" 172.30.174.2/32", "172.30.174.2/32 ", "172.30.174.2/32, ::1/128", "172.30.174.2/32\n",
	} {
		t.Run(raw, func(t *testing.T) {
			_, err := loadConfig(func(key string) string {
				switch key {
				case "PUBLIC_ORIGIN":
					return "https://community.example"
				case "TRUSTED_PROXY_CIDRS":
					return raw
				}
				return ""
			})
			if err == nil || !strings.Contains(err.Error(), "TRUSTED_PROXY_CIDRS") {
				t.Fatalf("malformed proxy configuration was not rejected: %v", err)
			}
		})
	}
}
