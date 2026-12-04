package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"io"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func communityImageFixture(t *testing.T, format string) []byte {
	t.Helper()
	picture := image.NewNRGBA(image.Rect(0, 0, 4, 3))
	for y := range 3 {
		for x := range 4 {
			picture.SetNRGBA(x, y, color.NRGBA{R: uint8(x * 60), G: uint8(y * 90), B: 120, A: 255})
		}
	}
	var encoded bytes.Buffer
	var err error
	switch format {
	case "png":
		err = png.Encode(&encoded, picture)
	case "jpeg":
		err = jpeg.Encode(&encoded, picture, nil)
	case "gif":
		err = gif.Encode(&encoded, picture, nil)
	default:
		t.Fatalf("unsupported test image format %q", format)
	}
	if err != nil {
		t.Fatal(err)
	}
	return encoded.Bytes()
}

func communityPNGWithMetadata(t *testing.T) []byte {
	t.Helper()
	original := communityImageFixture(t, "png")
	metadata := []byte("Comment\x00private metadata sentinel")
	chunk := make([]byte, 12+len(metadata))
	binary.BigEndian.PutUint32(chunk[:4], uint32(len(metadata)))
	copy(chunk[4:8], "tEXt")
	copy(chunk[8:], metadata)
	binary.BigEndian.PutUint32(chunk[len(chunk)-4:], crc32.ChecksumIEEE(chunk[4:len(chunk)-4]))
	result := append(bytes.Clone(original[:33]), chunk...)
	return append(result, original[33:]...)
}

func TestNormalizeCommunityImageStripsMetadataAndProducesSafeFormats(t *testing.T) {
	for _, format := range []string{"png", "jpeg", "gif"} {
		t.Run(format, func(t *testing.T) {
			original := communityImageFixture(t, format)
			sentinel := []byte("private metadata sentinel")
			switch format {
			case "png":
				original = communityPNGWithMetadata(t)
			case "jpeg":
				comment := append([]byte{0xff, 0xfe, 0, byte(len(sentinel) + 2)}, sentinel...)
				original = append(append(bytes.Clone(original[:2]), comment...), original[2:]...)
			case "gif":
				comment := append([]byte{0x21, 0xfe, byte(len(sentinel))}, sentinel...)
				comment = append(comment, 0)
				original = append(append(bytes.Clone(original[:len(original)-1]), comment...), 0x3b)
			}
			original = append(original, []byte("trailing private bytes")...)
			data, contentType, err := normalizeCommunityImage(original)
			if err != nil {
				t.Fatal(err)
			}
			if bytes.Contains(data, sentinel) || bytes.Contains(data, []byte("trailing private bytes")) {
				t.Fatal("normalized image retained source metadata")
			}
			decoded, outputFormat, err := image.Decode(bytes.NewReader(data))
			if err != nil || decoded.Bounds() != image.Rect(0, 0, 4, 3) {
				t.Fatalf("normalized image is invalid: image=%v error=%v", decoded, err)
			}
			wantFormat, wantMIME := "png", "image/png"
			if format == "jpeg" {
				wantFormat, wantMIME = "jpeg", "image/jpeg"
			}
			if outputFormat != wantFormat || contentType != wantMIME || len(data) > maxCommunityImageBytes {
				t.Fatalf("unexpected normalized result: format=%s MIME=%s bytes=%d", outputFormat, contentType, len(data))
			}
		})
	}
}

func TestNormalizeCommunityImageRejectsDimensionsBeforeDecodingPixels(t *testing.T) {
	for _, dimensions := range [][2]uint32{{4097, 1}, {1, 4097}, {2001, 2000}, {4096, 4096}} {
		t.Run(fmt.Sprintf("%dx%d", dimensions[0], dimensions[1]), func(t *testing.T) {
			data := communityImageFixture(t, "png")
			binary.BigEndian.PutUint32(data[16:20], dimensions[0])
			binary.BigEndian.PutUint32(data[20:24], dimensions[1])
			binary.BigEndian.PutUint32(data[29:33], crc32.ChecksumIEEE(data[12:29]))
			// The compressed pixels still describe 4x3; a full decode would instead fail as corrupt.
			if _, _, err := normalizeCommunityImage(data); !errors.Is(err, errCommunityImageTooLarge) {
				t.Fatalf("oversized image error = %v", err)
			}
		})
	}
	if !validCommunityImageDimensions(2000, 2000) || !validCommunityImageDimensions(4096, 1) {
		t.Fatal("valid boundary dimensions were rejected")
	}
	if validCommunityImageDimensions(0, 1) || validCommunityImageDimensions(-1, 1) {
		t.Fatal("invalid dimensions were accepted")
	}
}

func TestNormalizeCommunityImageRejectsOversizedAndUnsupportedInput(t *testing.T) {
	if _, _, err := normalizeCommunityImage(make([]byte, maxCommunityImageBytes+1)); !errors.Is(err, errCommunityImageTooLarge) {
		t.Fatalf("oversized input error = %v", err)
	}
	for _, data := range [][]byte{nil, []byte("<svg xmlns='http://www.w3.org/2000/svg'></svg>"), []byte("RIFFxxxxWEBP"), []byte("GIF89a")} {
		if _, _, err := normalizeCommunityImage(data); !errors.Is(err, errCommunityImageInvalid) {
			t.Fatalf("unsupported input error = %v", err)
		}
	}
	corrupt := communityImageFixture(t, "png")
	corrupt[len(corrupt)/2] ^= 0xff
	if _, _, err := normalizeCommunityImage(corrupt); err == nil {
		t.Fatal("corrupt image was accepted")
	}
}

func TestCommunityImageOutputWriterEnforcesLimitWithoutByteWriterBypass(t *testing.T) {
	var output communityImageBuffer
	if _, bypass := any(&output).(io.ByteWriter); bypass {
		t.Fatal("image encoders can bypass the bounded Write method")
	}
	if _, err := output.Write(make([]byte, maxCommunityImageBytes-1)); err != nil {
		t.Fatal(err)
	}
	if n, err := output.Write([]byte{1, 2}); n != 0 || !errors.Is(err, errCommunityImageTooLarge) {
		t.Fatalf("overflow write = %d, %v", n, err)
	}
	if _, err := output.Write([]byte{1}); err != nil || output.buffer.Len() != maxCommunityImageBytes {
		t.Fatalf("exact-limit write: bytes=%d error=%v", output.buffer.Len(), err)
	}
	if _, err := output.Write([]byte{1}); !errors.Is(err, errCommunityImageTooLarge) {
		t.Fatalf("full output write error = %v", err)
	}
}

func TestCommunityImageURLAllowsOnlyApprovedHTTPSProviderSources(t *testing.T) {
	for _, rawURL := range []string{
		"https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/cover.jpg",
		"https://image.tmdb.org:443/t/p/w500/cover.jpg",
		"https://media.kitsu.app/anime/poster_images/1/large.jpg?1597604210",
		"https://media.kitsu.io/anime/poster_images/1/large.jpg",
		"https://S4.ANILIST.CO/cover.png",
	} {
		if parsed, err := communityImageURL(rawURL); err != nil || parsed.Port() != "" {
			t.Errorf("approved URL %q: parsed=%v error=%v", rawURL, parsed, err)
		}
	}
	for _, rawURL := range []string{
		"http://s4.anilist.co/cover.png", "https://localhost/cover.png", "https://127.0.0.1/cover.png",
		"https://[::1]/cover.png", "https://example.com/cover.png", "https://s4.anilist.co.evil.test/cover.png",
		"https://evil.s4.anilist.co/cover.png", "https://s4.anilist.co./cover.png", "//s4.anilist.co/cover.png",
		"https://user:secret@s4.anilist.co/cover.png", "https://s4.anilist.co:80/cover.png",
		"https://s4.anilist.co:8443/cover.png", "https://s4.anilist.co:/cover.png",
		"https://s4.anilist.co/cover.png#fragment", "https://s4.anilist.co/cover.png#",
		"https://s4.anilist.co/cover.png?token=secret", "https://image.tmdb.org/cover.png?url=https://localhost",
		"https://covers.openlibrary.org/b/id/123-L.jpg?default=false&url=http://localhost",
		"https://covers.openlibrary.org/b/id/123-L.jpg", "https://covers.openlibrary.org/b/id/123-L.jpg?default=false",
		"https://media.kitsu.app/cover.jpg?token=secret", "https://media.kitsu.app/cover.jpg?123&456",
		"https://s4.anilist.co/cover.png?", "https://s4.anilist.co/%0acover.png",
		"https://s4.anilist.co/\\cover.png", "https://s4.anilist.co/%5ccover.png",
		"https://media.rawg.io/media/games/cover.jpg", "https://s1.anilist.co/cover.jpg",
		"https://s4.anilist.co/" + strings.Repeat("x", 4096),
	} {
		if _, err := communityImageURL(rawURL); !errors.Is(err, errCommunityImageURL) {
			t.Errorf("unapproved URL %q error = %v", rawURL, err)
		}
	}
}

func TestCommunityImageAddressRejectsNonPublicRanges(t *testing.T) {
	for _, raw := range []string{
		"0.0.0.0", "0.1.2.3", "10.0.0.1", "100.64.0.1", "100.127.255.254", "127.0.0.1",
		"169.254.169.254", "172.16.0.1", "172.31.255.254", "192.0.0.9", "192.0.2.1",
		"192.88.99.1", "192.168.1.1", "198.18.0.1", "198.19.255.254", "198.51.100.1",
		"203.0.113.1", "224.0.0.1", "239.255.255.255", "240.0.0.1", "255.255.255.255",
		"::", "::1", "::ffff:127.0.0.1", "::ffff:192.168.1.1", "::ffff:100.64.0.1",
		"fc00::1", "fd12::1", "fe80::1", "fe80::1%eth0", "ff02::1", "fec0::1",
		"64:ff9b::a00:1", "64:ff9b:1::1", "100::1", "2001::1", "2001:2::1",
		"2001:10::1", "2001:20::1", "2001:db8::1", "2002:7f00:1::1", "3ffe::1", "3fff::1", "4000::1",
	} {
		if publicCommunityImageAddress(netip.MustParseAddr(raw)) {
			t.Errorf("non-public address %s was accepted", raw)
		}
	}
	if publicCommunityImageAddress(netip.Addr{}) {
		t.Fatal("invalid address was accepted")
	}
	for _, raw := range []string{"1.1.1.1", "8.8.8.8", "93.184.216.34", "2606:4700:4700::1111", "2001:4860:4860::8888"} {
		if !publicCommunityImageAddress(netip.MustParseAddr(raw)) {
			t.Errorf("public address %s was rejected", raw)
		}
	}
}

func TestCommunityImageDialerPinsValidatedDNSAnswers(t *testing.T) {
	lookups := 0
	var dialed []string
	left, right := net.Pipe()
	t.Cleanup(func() {
		_ = left.Close()
		_ = right.Close()
	})
	dialer := communityImageDialer{
		lookup: func(_ context.Context, network, host string) ([]netip.Addr, error) {
			lookups++
			if network != "ip" || host != "s4.anilist.co" {
				t.Fatalf("unexpected DNS lookup: %s %s", network, host)
			}
			return []netip.Addr{netip.MustParseAddr("8.8.8.8"), netip.MustParseAddr("2606:4700:4700::1111")}, nil
		},
		dial: func(_ context.Context, network, address string) (net.Conn, error) {
			if network != "tcp" {
				t.Fatalf("unexpected socket network %s", network)
			}
			dialed = append(dialed, address)
			if len(dialed) == 1 {
				return nil, errors.New("first public address is offline")
			}
			return left, nil
		},
	}
	connection, err := dialer.dialContext(context.Background(), "tcp", "s4.anilist.co:443")
	if err != nil || connection != left || lookups != 1 || len(dialed) != 2 || dialed[0] != "8.8.8.8:443" || dialed[1] != "[2606:4700:4700::1111]:443" {
		t.Fatalf("pinned dial: connection=%v lookups=%d addresses=%v error=%v", connection, lookups, dialed, err)
	}
}

func TestCommunityImageDialerRejectsEveryAnswerBeforeOpeningSockets(t *testing.T) {
	for _, address := range []string{"127.0.0.1", "169.254.169.254", "100.64.0.1", "::1", "2001:db8::1"} {
		t.Run(address, func(t *testing.T) {
			dialer := communityImageDialer{
				lookup: func(context.Context, string, string) ([]netip.Addr, error) {
					return []netip.Addr{netip.MustParseAddr("8.8.8.8"), netip.MustParseAddr(address)}, nil
				},
				dial: func(context.Context, string, string) (net.Conn, error) {
					t.Fatal("opened a socket before validating the full DNS answer")
					return nil, nil
				},
			}
			if _, err := dialer.dialContext(context.Background(), "tcp", "s4.anilist.co:443"); !errors.Is(err, errCommunityImageAddress) {
				t.Fatalf("non-public DNS answer error = %v", err)
			}
		})
	}
	dialer := communityImageDialer{
		lookup: func(context.Context, string, string) ([]netip.Addr, error) {
			t.Fatal("resolved an unapproved host or port")
			return nil, nil
		},
	}
	for _, address := range []string{"localhost:443", "s4.anilist.co:80", "127.0.0.1:443", "s4.anilist.co"} {
		if _, err := dialer.dialContext(context.Background(), "tcp", address); err == nil {
			t.Fatalf("unapproved dial address %q was accepted", address)
		}
	}
}

func communityImageResponse(request *http.Request, data []byte) *http.Response {
	return &http.Response{
		StatusCode: http.StatusOK, Header: make(http.Header),
		Body: io.NopCloser(bytes.NewReader(data)), ContentLength: int64(len(data)), Request: request,
	}
}

func TestCommunityImageLoaderDisablesProxiesAndRedirects(t *testing.T) {
	loader := newCommunityImageLoader()
	transport, ok := loader.client.Transport.(*http.Transport)
	if !ok || transport.Proxy != nil || transport.DialContext == nil || transport.TLSClientConfig.MinVersion < tls.VersionTLS12 ||
		transport.TLSClientConfig.InsecureSkipVerify || transport.ResponseHeaderTimeout <= 0 || transport.TLSHandshakeTimeout <= 0 ||
		loader.client.Timeout <= 0 || loader.client.Timeout > 15*time.Second || !transport.DisableCompression {
		t.Fatal("image client lacks required network security bounds")
	}
	calls := 0
	loader.client.Transport = imageRoundTripFunc(func(request *http.Request) (*http.Response, error) {
		calls++
		response := communityImageResponse(request, nil)
		response.StatusCode = http.StatusFound
		response.Header.Set("Location", "https://image.tmdb.org/redirected.jpg")
		return response, nil
	})
	if _, _, err := loader.load(context.Background(), "https://s4.anilist.co/cover.jpg"); err == nil || calls != 1 {
		t.Fatalf("redirect was followed: calls=%d error=%v", calls, err)
	}
}

func TestCommunityImageLoaderNeverFetchesUnsupportedSources(t *testing.T) {
	loader := newCommunityImageLoader()
	loader.client.Transport = imageRoundTripFunc(func(*http.Request) (*http.Response, error) {
		t.Fatal("attempted a request for an unsupported or local URL")
		return nil, nil
	})
	for _, rawURL := range []string{"http://localhost:8080/cover.png", "https://127.0.0.1/cover.png", "https://example.com/manual.png", "https://media.rawg.io/media/cover.jpg"} {
		if _, _, err := loader.load(context.Background(), rawURL); !errors.Is(err, errCommunityImageURL) {
			t.Fatalf("unsupported source error = %v", err)
		}
	}
}

func TestCommunityImageLoaderCachesNormalizedOwnedBytesAndExpires(t *testing.T) {
	loader := newCommunityImageLoader()
	now := time.Unix(1700000000, 0)
	loader.now = func() time.Time { return now }
	original := communityPNGWithMetadata(t)
	calls := 0
	loader.client.Transport = imageRoundTripFunc(func(request *http.Request) (*http.Response, error) {
		calls++
		if request.Header.Get("Authorization") != "" || request.Header.Get("Cookie") != "" || request.Header.Get("Accept-Encoding") != "" {
			t.Fatal("image request carries credentials or compression negotiation")
		}
		if request.Header.Get("Accept") != "image/png,image/jpeg,image/gif" {
			t.Fatal("image request advertises unsupported formats")
		}
		return communityImageResponse(request, original), nil
	})
	first, contentType, err := loader.load(context.Background(), "https://s4.anilist.co:443/cover.png")
	if err != nil || contentType != "image/png" || bytes.Contains(first, []byte("private metadata sentinel")) {
		t.Fatalf("first normalized load: MIME=%s error=%v", contentType, err)
	}
	want := bytes.Clone(first)
	first[0] ^= 0xff
	second, _, err := loader.load(context.Background(), "https://s4.anilist.co/cover.png")
	if err != nil || !bytes.Equal(second, want) || calls != 1 {
		t.Fatalf("cache did not own normalized bytes: calls=%d error=%v", calls, err)
	}
	second[0] ^= 0xff
	third, _, err := loader.load(context.Background(), "https://s4.anilist.co/cover.png")
	if err != nil || !bytes.Equal(third, want) || calls != 1 {
		t.Fatal("cache exposed mutable cached data")
	}
	now = now.Add(communityImageCacheTTL)
	if _, _, err := loader.load(context.Background(), "https://s4.anilist.co/cover.png"); err != nil || calls != 2 {
		t.Fatalf("expired success was not refreshed: calls=%d error=%v", calls, err)
	}
}

func TestCommunityImageLoaderCachesFailuresOnlyBriefly(t *testing.T) {
	loader := newCommunityImageLoader()
	now := time.Unix(1700000000, 0)
	loader.now = func() time.Time { return now }
	imageData := communityImageFixture(t, "png")
	calls := 0
	loader.client.Transport = imageRoundTripFunc(func(request *http.Request) (*http.Response, error) {
		calls++
		response := communityImageResponse(request, imageData)
		if calls == 1 {
			response.StatusCode = http.StatusServiceUnavailable
		}
		return response, nil
	})
	for range 2 {
		if _, _, err := loader.load(context.Background(), "https://s4.anilist.co/cover.png"); !errors.Is(err, errCommunityImageUnavailable) {
			t.Fatalf("temporary failure error = %v", err)
		}
	}
	if calls != 1 {
		t.Fatalf("temporary failure was not cached: calls=%d", calls)
	}
	now = now.Add(communityImageFailureTTL)
	if _, _, err := loader.load(context.Background(), "https://s4.anilist.co/cover.png"); err != nil || calls != 2 {
		t.Fatalf("temporary failure did not expire: calls=%d error=%v", calls, err)
	}
}

type communityImageTrackingBody struct {
	reader io.Reader
	read   int
	closed bool
}

func (b *communityImageTrackingBody) Read(data []byte) (int, error) {
	n, err := b.reader.Read(data)
	b.read += n
	return n, err
}

func (b *communityImageTrackingBody) Close() error {
	b.closed = true
	return nil
}

func TestCommunityImageLoaderBoundsDeclaredAndStreamedBodies(t *testing.T) {
	for _, declared := range []int64{-1, maxCommunityImageBytes + 1} {
		t.Run(fmt.Sprint(declared), func(t *testing.T) {
			body := &communityImageTrackingBody{reader: bytes.NewReader(make([]byte, maxCommunityImageBytes+1024))}
			loader := newCommunityImageLoader()
			loader.client.Transport = imageRoundTripFunc(func(request *http.Request) (*http.Response, error) {
				response := communityImageResponse(request, nil)
				response.Body, response.ContentLength = body, declared
				return response, nil
			})
			if _, _, err := loader.load(context.Background(), "https://s4.anilist.co/cover.png"); !errors.Is(err, errCommunityImageTooLarge) {
				t.Fatalf("oversized response error = %v", err)
			}
			wantRead := maxCommunityImageBytes + 1
			if declared > maxCommunityImageBytes {
				wantRead = 0
			}
			if body.read != wantRead || !body.closed {
				t.Fatalf("body bounds: read=%d want=%d closed=%v", body.read, wantRead, body.closed)
			}
		})
	}
}

func TestCommunityImageLoaderBoundsCacheAndEvictsLeastRecentlyUsed(t *testing.T) {
	loader := newCommunityImageLoader()
	picture := communityImageFixture(t, "png")
	calls := 0
	loader.client.Transport = imageRoundTripFunc(func(request *http.Request) (*http.Response, error) {
		calls++
		return communityImageResponse(request, picture), nil
	})
	load := func(index int) {
		t.Helper()
		if _, _, err := loader.load(context.Background(), fmt.Sprintf("https://s4.anilist.co/cover/%d.png", index)); err != nil {
			t.Fatal(err)
		}
	}
	for index := range communityImageCacheEntries {
		load(index)
	}
	load(0)
	load(communityImageCacheEntries)
	load(0)
	if calls != communityImageCacheEntries+1 || len(loader.cache) != communityImageCacheEntries {
		t.Fatal("recent image was evicted or entry bound was exceeded")
	}
	load(1)
	if calls != communityImageCacheEntries+2 {
		t.Fatal("least recently used image was not evicted")
	}
	large := make([]byte, maxCommunityImageBytes)
	loader.mu.Lock()
	for index := range communityImageCacheBytes/maxCommunityImageBytes + 1 {
		loader.rememberLocked(fmt.Sprintf("large-%d", index), large, "image/png", nil)
	}
	cacheBytes, entries := loader.cacheBytes, len(loader.cache)
	loader.mu.Unlock()
	if cacheBytes > communityImageCacheBytes || entries > communityImageCacheBytes/maxCommunityImageBytes {
		t.Fatalf("cache byte bound exceeded: bytes=%d entries=%d", cacheBytes, entries)
	}
}

func TestCommunityImageLoaderCoalescesConcurrentRequests(t *testing.T) {
	loader := newCommunityImageLoader()
	picture := communityImageFixture(t, "png")
	started, release := make(chan struct{}), make(chan struct{})
	var calls atomic.Int32
	loader.client.Transport = imageRoundTripFunc(func(request *http.Request) (*http.Response, error) {
		if calls.Add(1) == 1 {
			close(started)
		}
		<-release
		return communityImageResponse(request, picture), nil
	})
	var workers sync.WaitGroup
	for range 16 {
		workers.Go(func() {
			data, contentType, err := loader.load(context.Background(), "https://s4.anilist.co/cover.png")
			if err != nil || len(data) == 0 || contentType != "image/png" {
				t.Errorf("concurrent load: bytes=%d MIME=%s error=%v", len(data), contentType, err)
			}
		})
	}
	<-started
	close(release)
	workers.Wait()
	if calls.Load() != 1 {
		t.Fatalf("concurrent requests were not coalesced: calls=%d", calls.Load())
	}
}

func TestCommunityImageLoaderDoesNotCacheCallerCancellation(t *testing.T) {
	loader := newCommunityImageLoader()
	picture := communityImageFixture(t, "png")
	started := make(chan struct{})
	calls := 0
	loader.client.Transport = imageRoundTripFunc(func(request *http.Request) (*http.Response, error) {
		calls++
		if calls == 1 {
			close(started)
			<-request.Context().Done()
			return nil, request.Context().Err()
		}
		return communityImageResponse(request, picture), nil
	})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	result := make(chan error, 1)
	go func() {
		_, _, err := loader.load(ctx, "https://s4.anilist.co/cover.png")
		result <- err
	}()
	<-started
	cancel()
	if err := <-result; !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled request error = %v", err)
	}
	if _, _, err := loader.load(context.Background(), "https://s4.anilist.co/cover.png"); err != nil || calls != 2 {
		t.Fatalf("caller cancellation poisoned cache: calls=%d error=%v", calls, err)
	}
	alreadyCanceled, stop := context.WithCancel(context.Background())
	stop()
	if _, _, err := loader.load(alreadyCanceled, "https://s4.anilist.co/cover.png"); !errors.Is(err, context.Canceled) || calls != 2 {
		t.Fatalf("already-canceled request was used: calls=%d error=%v", calls, err)
	}
}
