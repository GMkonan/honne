package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"image"
	_ "image/gif"
	"image/jpeg"
	"image/png"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"sync"
	"time"
)

const (
	maxCommunityImageBytes        = 2 << 20
	maxCommunityImagePixels       = 4_000_000
	maxCommunityImageDimension    = 4096
	communityImageCacheEntries    = 128
	communityImageCacheBytes      = 16 << 20
	communityImageCacheTTL        = 6 * time.Hour
	communityImageFailureTTL      = time.Minute
	communityImageRequestTimeout  = 10 * time.Second
	communityImageConcurrentLoads = 4
)

var (
	errCommunityImageTooLarge    = errors.New("community image exceeds size limits")
	errCommunityImageInvalid     = errors.New("community image is not a valid PNG, JPEG or GIF")
	errCommunityImageURL         = errors.New("community image URL is not permitted")
	errCommunityImageAddress     = errors.New("community image address is not public")
	errCommunityImageUnavailable = errors.New("community image provider is unavailable")
)

type communityImageBuffer struct {
	buffer bytes.Buffer
}

func (b *communityImageBuffer) Write(data []byte) (int, error) {
	if len(data) > maxCommunityImageBytes-b.buffer.Len() {
		return 0, errCommunityImageTooLarge
	}
	return b.buffer.Write(data)
}

// Decoding and re-encoding deliberately discards metadata, trailing data and GIF animation.
func normalizeCommunityImage(data []byte) ([]byte, string, error) {
	if len(data) > maxCommunityImageBytes {
		return nil, "", errCommunityImageTooLarge
	}
	config, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || (format != "png" && format != "jpeg" && format != "gif") {
		return nil, "", errCommunityImageInvalid
	}
	if !validCommunityImageDimensions(config.Width, config.Height) {
		return nil, "", errCommunityImageTooLarge
	}
	decoded, decodedFormat, err := image.Decode(bytes.NewReader(data))
	if err != nil || decodedFormat != format {
		return nil, "", errCommunityImageInvalid
	}
	if !validCommunityImageDimensions(decoded.Bounds().Dx(), decoded.Bounds().Dy()) {
		return nil, "", errCommunityImageTooLarge
	}
	var output communityImageBuffer
	contentType := "image/png"
	if format == "jpeg" {
		contentType = "image/jpeg"
		err = jpeg.Encode(&output, decoded, &jpeg.Options{Quality: 85})
	} else {
		err = png.Encode(&output, decoded)
	}
	if err != nil {
		if errors.Is(err, errCommunityImageTooLarge) {
			return nil, "", errCommunityImageTooLarge
		}
		return nil, "", errCommunityImageInvalid
	}
	return output.buffer.Bytes(), contentType, nil
}

func validCommunityImageDimensions(width, height int) bool {
	return width > 0 && height > 0 && width <= maxCommunityImageDimension &&
		height <= maxCommunityImageDimension && int64(width)*int64(height) <= maxCommunityImagePixels
}

func communityImageURL(rawURL string) (*url.URL, error) {
	if len(rawURL) > 4096 || strings.ContainsAny(rawURL, "\\#") {
		return nil, errCommunityImageURL
	}
	parsed, err := url.Parse(rawURL)
	if err != nil || parsed.Scheme != "https" || parsed.Opaque != "" || parsed.User != nil || parsed.ForceQuery {
		return nil, errCommunityImageURL
	}
	host := strings.ToLower(parsed.Hostname())
	if strings.ToLower(parsed.Host) != host && strings.ToLower(parsed.Host) != host+":443" {
		return nil, errCommunityImageURL
	}
	switch host {
	case "s4.anilist.co", "image.tmdb.org", "media.kitsu.app", "media.kitsu.io":
	default:
		return nil, errCommunityImageURL
	}
	if parsed.RawQuery != "" && !safeCommunityImageQuery(host, parsed.RawQuery) {
		return nil, errCommunityImageURL
	}
	for _, value := range parsed.Path {
		if value < 0x20 || value == 0x7f || value == '\\' {
			return nil, errCommunityImageURL
		}
	}
	parsed.Host = host
	return parsed, nil
}

func safeCommunityImageQuery(host, query string) bool {
	switch host {
	case "media.kitsu.app", "media.kitsu.io":
		// Kitsu's public poster URLs use a bare numeric cache-busting timestamp.
		if len(query) > 20 {
			return false
		}
		for _, value := range query {
			if value < '0' || value > '9' {
				return false
			}
		}
		return query != ""
	default:
		return false
	}
}

var communityImageNonPublicPrefixes = [...]netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("10.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("127.0.0.0/8"),
	netip.MustParsePrefix("169.254.0.0/16"),
	netip.MustParsePrefix("172.16.0.0/12"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("192.88.99.0/24"),
	netip.MustParsePrefix("192.168.0.0/16"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("203.0.113.0/24"),
	netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("2001::/23"),
	netip.MustParsePrefix("2001:db8::/32"),
	netip.MustParsePrefix("2002::/16"),
	netip.MustParsePrefix("3ffe::/16"),
	netip.MustParsePrefix("3fff::/20"),
}

var communityImageGlobalIPv6 = netip.MustParsePrefix("2000::/3")

func publicCommunityImageAddress(address netip.Addr) bool {
	if !address.IsValid() || address.Zone() != "" {
		return false
	}
	address = address.Unmap()
	if !address.IsGlobalUnicast() || address.IsPrivate() || (address.Is6() && !communityImageGlobalIPv6.Contains(address)) {
		return false
	}
	for _, prefix := range communityImageNonPublicPrefixes {
		if prefix.Contains(address) {
			return false
		}
	}
	return true
}

type communityImageDialer struct {
	lookup func(context.Context, string, string) ([]netip.Addr, error)
	dial   func(context.Context, string, string) (net.Conn, error)
}

func (d communityImageDialer) dialContext(ctx context.Context, network, address string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil || port != "443" || (network != "tcp" && network != "tcp4" && network != "tcp6") {
		return nil, errCommunityImageURL
	}
	if _, err := communityImageURL("https://" + host); err != nil {
		return nil, err
	}
	addresses, err := d.lookup(ctx, "ip", host)
	if err != nil || len(addresses) == 0 || len(addresses) > 32 {
		return nil, errCommunityImageUnavailable
	}
	// Reject mixed public/private answers before opening any socket. Never resolve again while dialing.
	for _, resolved := range addresses {
		if !publicCommunityImageAddress(resolved) {
			return nil, errCommunityImageAddress
		}
	}
	for _, resolved := range addresses {
		resolved = resolved.Unmap()
		if (network == "tcp4" && !resolved.Is4()) || (network == "tcp6" && !resolved.Is6()) {
			continue
		}
		connection, err := d.dial(ctx, network, net.JoinHostPort(resolved.String(), port))
		if err == nil {
			return connection, nil
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
	}
	return nil, errCommunityImageUnavailable
}

type communityImageCacheEntry struct {
	data      []byte
	mime      string
	err       error
	expiresAt time.Time
	used      uint64
}

type communityImageLoader struct {
	client *http.Client
	now    func() time.Time
	slots  chan struct{}

	mu         sync.Mutex
	cache      map[string]communityImageCacheEntry
	inflight   map[string]chan struct{}
	cacheBytes int
	clock      uint64
}

func newCommunityImageLoader() *communityImageLoader {
	dialer := communityImageDialer{
		lookup: net.DefaultResolver.LookupNetIP,
		dial:   (&net.Dialer{Timeout: 3 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
	}
	transport := &http.Transport{
		Proxy:                  nil,
		DialContext:            dialer.dialContext,
		TLSClientConfig:        &tls.Config{MinVersion: tls.VersionTLS12},
		TLSHandshakeTimeout:    3 * time.Second,
		ResponseHeaderTimeout:  4 * time.Second,
		IdleConnTimeout:        30 * time.Second,
		MaxIdleConns:           8,
		MaxIdleConnsPerHost:    2,
		MaxConnsPerHost:        communityImageConcurrentLoads,
		MaxResponseHeaderBytes: 32 << 10,
		DisableCompression:     true,
	}
	return &communityImageLoader{
		client: &http.Client{
			Transport: transport,
			Timeout:   communityImageRequestTimeout,
			CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
				return errCommunityImageURL
			},
		},
		now:      time.Now,
		slots:    make(chan struct{}, communityImageConcurrentLoads),
		cache:    make(map[string]communityImageCacheEntry),
		inflight: make(map[string]chan struct{}),
	}
}

// The caller must copy work out of the store before load; no store mutex may span this I/O.
func (l *communityImageLoader) load(ctx context.Context, rawURL string) ([]byte, string, error) {
	imageURL, err := communityImageURL(rawURL)
	if err != nil {
		return nil, "", err
	}
	key := imageURL.String()
	for {
		if err := ctx.Err(); err != nil {
			return nil, "", err
		}
		l.mu.Lock()
		entry, cached := l.cachedLocked(key)
		pending := l.inflight[key]
		l.mu.Unlock()
		if cached {
			return entry.data, entry.mime, entry.err
		}
		if pending != nil {
			select {
			case <-pending:
				continue
			case <-ctx.Done():
				return nil, "", ctx.Err()
			}
		}
		select {
		case l.slots <- struct{}{}:
		case <-ctx.Done():
			return nil, "", ctx.Err()
		}
		l.mu.Lock()
		entry, cached = l.cachedLocked(key)
		pending = l.inflight[key]
		if cached || pending != nil {
			l.mu.Unlock()
			<-l.slots
			if cached {
				return entry.data, entry.mime, entry.err
			}
			continue
		}
		pending = make(chan struct{})
		l.inflight[key] = pending
		l.mu.Unlock()

		data, contentType, loadErr := l.fetch(ctx, imageURL)
		l.mu.Lock()
		if loadErr == nil || ctx.Err() == nil {
			l.rememberLocked(key, data, contentType, loadErr)
		}
		delete(l.inflight, key)
		close(pending)
		l.mu.Unlock()
		<-l.slots
		return data, contentType, loadErr
	}
}

func (l *communityImageLoader) fetch(ctx context.Context, imageURL *url.URL) ([]byte, string, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, imageURL.String(), nil)
	if err != nil {
		return nil, "", errCommunityImageURL
	}
	request.Header.Set("Accept", "image/png,image/jpeg,image/gif")
	request.Header.Set("User-Agent", "Honne community publisher")
	response, err := l.client.Do(request)
	if err != nil {
		if ctx.Err() != nil {
			return nil, "", ctx.Err()
		}
		return nil, "", errCommunityImageUnavailable
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, "", errCommunityImageUnavailable
	}
	if response.ContentLength > maxCommunityImageBytes {
		return nil, "", errCommunityImageTooLarge
	}
	if encoding := response.Header.Get("Content-Encoding"); encoding != "" && !strings.EqualFold(encoding, "identity") {
		return nil, "", errCommunityImageInvalid
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, maxCommunityImageBytes+1))
	if err != nil {
		if ctx.Err() != nil {
			return nil, "", ctx.Err()
		}
		return nil, "", errCommunityImageUnavailable
	}
	return normalizeCommunityImage(data)
}

func (l *communityImageLoader) cachedLocked(key string) (communityImageCacheEntry, bool) {
	now := l.now()
	for cachedKey, entry := range l.cache {
		if !now.Before(entry.expiresAt) {
			l.cacheBytes -= len(entry.data)
			delete(l.cache, cachedKey)
		}
	}
	entry, ok := l.cache[key]
	if ok {
		l.clock++
		entry.used = l.clock
		l.cache[key] = entry
		entry.data = bytes.Clone(entry.data)
	}
	return entry, ok
}

func (l *communityImageLoader) rememberLocked(key string, data []byte, contentType string, err error) {
	if previous, ok := l.cache[key]; ok {
		l.cacheBytes -= len(previous.data)
		delete(l.cache, key)
	}
	for len(l.cache) >= communityImageCacheEntries || l.cacheBytes+len(data) > communityImageCacheBytes {
		var oldestKey string
		var oldest uint64
		for cachedKey, entry := range l.cache {
			if oldestKey == "" || entry.used < oldest {
				oldestKey, oldest = cachedKey, entry.used
			}
		}
		if oldestKey == "" {
			return
		}
		l.cacheBytes -= len(l.cache[oldestKey].data)
		delete(l.cache, oldestKey)
	}
	ttl := communityImageCacheTTL
	if err != nil {
		ttl = communityImageFailureTTL
	}
	l.clock++
	l.cache[key] = communityImageCacheEntry{
		data: bytes.Clone(data), mime: contentType, err: err,
		expiresAt: l.now().Add(ttl), used: l.clock,
	}
	l.cacheBytes += len(data)
}
