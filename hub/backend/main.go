package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

type config struct {
	Port              string
	Database          string
	Origin            string
	TrustedProxyCIDRs []netip.Prefix
}

func loadConfig(getenv func(string) string) (config, error) {
	c := config{Port: getenv("PORT"), Database: getenv("SQLITE_PATH"), Origin: getenv("PUBLIC_ORIGIN")}
	if c.Port == "" {
		c.Port = "8080"
	}
	if c.Database == "" {
		c.Database = "/data/hub.db"
	}
	port, err := strconv.Atoi(c.Port)
	if err != nil || port < 1 || port > 65535 {
		return c, fmt.Errorf("PORT must be an integer between 1 and 65535")
	}
	c.Port = strconv.Itoa(port)
	if raw := getenv("TRUSTED_PROXY_CIDRS"); raw != "" {
		for _, entry := range strings.Split(raw, ",") {
			prefix, err := netip.ParsePrefix(entry)
			if err != nil {
				return c, fmt.Errorf("TRUSTED_PROXY_CIDRS must be a comma-separated list of IP prefixes")
			}
			if prefix.Addr().Is4In6() && prefix.Bits() >= 96 {
				prefix = netip.PrefixFrom(prefix.Addr().Unmap(), prefix.Bits()-96)
			}
			c.TrustedProxyCIDRs = append(c.TrustedProxyCIDRs, prefix.Masked())
		}
	}
	allowHTTP := false
	if raw := getenv("PUBLIC_ALLOW_HTTP"); raw != "" {
		if raw != "true" && raw != "false" {
			return c, fmt.Errorf("PUBLIC_ALLOW_HTTP must be true or false")
		}
		allowHTTP = raw == "true"
	}
	u, err := url.Parse(c.Origin)
	if strings.Contains(c.Origin, "#") {
		return c, fmt.Errorf("PUBLIC_ORIGIN must not contain a fragment")
	}
	if err != nil || u == nil || u.Host == "" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.RawFragment != "" || u.Opaque != "" || u.RawPath != "" || (u.Path != "" && u.Path != "/") || (u.Scheme != "https" && !(u.Scheme == "http" && allowHTTP)) {
		return c, fmt.Errorf("PUBLIC_ORIGIN must be a canonical HTTPS origin (HTTP requires explicit PUBLIC_ALLOW_HTTP=true)")
	}
	if strings.ContainsAny(u.Host, "\\\t\r\n ") {
		return c, fmt.Errorf("PUBLIC_ORIGIN contains an invalid hostname")
	}
	if strings.HasSuffix(u.Host, ":") {
		return c, fmt.Errorf("PUBLIC_ORIGIN contains an invalid port")
	}
	if raw := u.Port(); raw != "" {
		port, err := strconv.Atoi(raw)
		if err != nil || port < 1 || port > 65535 {
			return c, fmt.Errorf("PUBLIC_ORIGIN contains an invalid port")
		}
	}
	if strings.TrimSpace(c.Database) != c.Database || strings.ContainsRune(c.Database, 0) {
		return c, fmt.Errorf("SQLITE_PATH must be a valid database filename")
	}
	u.Path = ""
	u.Host = strings.ToLower(u.Host)
	c.Origin = u.String()
	return c, nil
}

func serve(ctx context.Context, c config, s *store, logger *slog.Logger) error {
	server := &http.Server{
		Addr:              net.JoinHostPort("", c.Port),
		Handler:           newAPI(s, logger, c.TrustedProxyCIDRs),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    16 << 10,
	}
	result := make(chan error, 1)
	go func() { result <- server.ListenAndServe() }()
	select {
	case err := <-result:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return fmt.Errorf("serve hub: %w", err)
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := server.Shutdown(shutdown); err != nil {
			_ = server.Close()
			return fmt.Errorf("shutdown hub: %w", err)
		}
		if err := <-result; err != nil && !errors.Is(err, http.ErrServerClosed) {
			return fmt.Errorf("stop hub: %w", err)
		}
		return nil
	}
}

func writeInviteFile(path, code string) error {
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return fmt.Errorf("create invite output: %w", err)
	}
	ok := false
	defer func() {
		_ = file.Close()
		if !ok {
			_ = os.Remove(path)
		}
	}()
	if _, err := io.WriteString(file, code+"\n"); err != nil {
		return fmt.Errorf("write invite output: %w", err)
	}
	if err := file.Sync(); err != nil {
		return fmt.Errorf("sync invite output: %w", err)
	}
	if err := file.Close(); err != nil {
		return fmt.Errorf("close invite output: %w", err)
	}
	directory, err := os.Open(filepath.Dir(path))
	if err != nil {
		return fmt.Errorf("open invite directory: %w", err)
	}
	defer directory.Close()
	if err := directory.Sync(); err != nil {
		return fmt.Errorf("sync invite directory: %w", err)
	}
	ok = true
	return nil
}

func run(ctx context.Context, args []string, c config, logger *slog.Logger) error {
	if len(args) == 0 {
		return fmt.Errorf("usage: hub serve | invite --out /path [--expires 168h] | moderate --handle name --action suspend|remove|restore")
	}
	if args[0] != "serve" && args[0] != "invite" && args[0] != "moderate" && args[0] != "moderate-lists" {
		return fmt.Errorf("unknown command; use serve, invite, moderate or moderate-lists")
	}
	flags := flag.NewFlagSet(args[0], flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	var out, handle, action string
	var publisherID int64
	var expires time.Duration
	switch args[0] {
	case "invite":
		flags.StringVar(&out, "out", "", "private output file (must not exist)")
		flags.DurationVar(&expires, "expires", 7*24*time.Hour, "invite lifetime, at most 720h")
	case "moderate":
		flags.StringVar(&handle, "handle", "", "canonical profile handle")
		flags.StringVar(&action, "action", "", "suspend, remove or restore admission")
	case "moderate-lists":
		flags.Int64Var(&publisherID, "publisher", 0, "list publisher identifier")
		flags.StringVar(&action, "action", "", "suspend, remove or restore admission")
	}
	if err := flags.Parse(args[1:]); err != nil || flags.NArg() != 0 {
		return fmt.Errorf("invalid command arguments")
	}
	if args[0] == "invite" && out == "" {
		return fmt.Errorf("invite requires --out /path; the file is created privately and never overwritten")
	}
	s, err := openStore(c.Database, c.Origin)
	if err != nil {
		return fmt.Errorf("open database (check path, permissions and supported schema): %w", err)
	}
	defer s.close()
	switch args[0] {
	case "serve":
		return serve(ctx, c, s, logger)
	case "invite":
		created := false
		err := s.issueInvite(ctx, expires, func(code string) error {
			if err := writeInviteFile(out, code); err != nil {
				return err
			}
			created = true
			return nil
		})
		if err != nil && created {
			_ = os.Remove(out)
		}
		return err
	case "moderate":
		return s.moderate(ctx, handle, action)
	case "moderate-lists":
		return s.moderateListPublisher(ctx, publisherID, action)
	}
	return nil
}

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stderr, nil))
	c, err := loadConfig(os.Getenv)
	if err != nil {
		logger.Error("hub_configuration_invalid", "reason", err.Error())
		os.Exit(1)
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if err := run(ctx, os.Args[1:], c, logger); err != nil {
		var known *apiError
		if errors.As(err, &known) {
			logger.Error("hub_command_failed", "reason", known.Message)
		} else {
			logger.Error("hub_command_failed", "reason", "Check command arguments, private database permissions, schema compatibility and output path.")
		}
		os.Exit(1)
	}
}
