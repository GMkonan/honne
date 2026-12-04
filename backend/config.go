package main

import (
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode/utf8"
)

type config struct {
	Port               string
	DataPath           string
	SQLitePath         string
	AllowedOrigin      string
	AppUsername        string
	AppPassword        string
	ProfileName        string
	ProfileAvatarURL   string
	ProfileCatEnabled  bool
	PublicHubURL       string
	PublicHubAllowHTTP bool

	AniListAPIURL     string
	KitsuAPIURL       string
	OpenLibraryAPIURL string
	TMDBAPIURL        string
	TMDBAPIToken      string
	RAWGAPIURL        string
	RAWGAPIKey        string
	AppContactEmail   string

	AniListClientID      string
	AniListClientSecret  string
	AniListRedirectURL   string
	AniListAuthPath      string
	AniListAuthorizeURL  string
	AniListTokenURL      string
	AniListDeleteEnabled bool
}

func loadConfig() (config, error) {
	deleteEnabled, err := envBool("ANILIST_DELETE_ON_LOCAL_DELETE", true)
	if err != nil {
		return config{}, err
	}
	profileName, err := loadProfileName()
	if err != nil {
		return config{}, err
	}
	profileAvatarURL, err := validateProfileAvatarURL(os.Getenv("PROFILE_AVATAR_URL"))
	if err != nil {
		return config{}, err
	}
	profileCatEnabled, err := envBool("PROFILE_CAT_ENABLED", false)
	if err != nil {
		return config{}, err
	}
	publicHubAllowHTTP, err := envBool("PUBLIC_HUB_ALLOW_HTTP", false)
	if err != nil {
		return config{}, err
	}
	publicHubURL, err := validateCommunityHubURL(os.Getenv("PUBLIC_HUB_URL"), publicHubAllowHTTP)
	if err != nil {
		return config{}, err
	}

	dataPath := envOr("DATA_PATH", "data/media.json")
	sqlitePath := envOr("SQLITE_PATH", filepath.Join(filepath.Dir(dataPath), "honne.db"))
	if sameFilePath(dataPath, sqlitePath) {
		return config{}, errors.New("SQLITE_PATH and DATA_PATH must refer to different files")
	}
	cfg := config{
		Port:                 envOr("PORT", "7417"),
		DataPath:             dataPath,
		SQLitePath:           sqlitePath,
		AllowedOrigin:        envOr("APP_ORIGIN", "http://localhost:5173"),
		AppUsername:          os.Getenv("APP_USERNAME"),
		AppPassword:          os.Getenv("APP_PASSWORD"),
		ProfileName:          profileName,
		ProfileAvatarURL:     profileAvatarURL,
		ProfileCatEnabled:    profileCatEnabled,
		PublicHubURL:         publicHubURL,
		PublicHubAllowHTTP:   publicHubAllowHTTP,
		AniListAPIURL:        envOr("ANILIST_API_URL", "https://graphql.anilist.co"),
		KitsuAPIURL:          envOr("KITSU_API_URL", "https://kitsu.io/api/edge"),
		OpenLibraryAPIURL:    envOr("OPEN_LIBRARY_API_URL", "https://openlibrary.org"),
		TMDBAPIURL:           envOr("TMDB_API_URL", "https://api.themoviedb.org/3"),
		TMDBAPIToken:         os.Getenv("TMDB_API_TOKEN"),
		RAWGAPIURL:           envOr("RAWG_API_URL", "https://api.rawg.io/api"),
		RAWGAPIKey:           strings.TrimSpace(os.Getenv("RAWG_API_KEY")),
		AppContactEmail:      os.Getenv("APP_CONTACT_EMAIL"),
		AniListClientID:      os.Getenv("ANILIST_CLIENT_ID"),
		AniListClientSecret:  os.Getenv("ANILIST_CLIENT_SECRET"),
		AniListRedirectURL:   os.Getenv("ANILIST_REDIRECT_URL"),
		AniListAuthPath:      envOr("ANILIST_AUTH_PATH", filepath.Join(filepath.Dir(sqlitePath), "anilist-auth.json")),
		AniListAuthorizeURL:  envOr("ANILIST_AUTHORIZE_URL", "https://anilist.co/api/v2/oauth/authorize"),
		AniListTokenURL:      envOr("ANILIST_TOKEN_URL", "https://anilist.co/api/v2/oauth/token"),
		AniListDeleteEnabled: deleteEnabled,
	}

	if (cfg.AppUsername == "") != (cfg.AppPassword == "") {
		return config{}, errors.New("APP_USERNAME and APP_PASSWORD must be supplied together")
	}
	oauthValues := []string{cfg.AniListClientID, cfg.AniListClientSecret, cfg.AniListRedirectURL}
	configured := 0
	for _, value := range oauthValues {
		if value != "" {
			configured++
		}
	}
	if configured != 0 && configured != len(oauthValues) {
		return config{}, errors.New("ANILIST_CLIENT_ID, ANILIST_CLIENT_SECRET, and ANILIST_REDIRECT_URL must be supplied together")
	}
	if !validHTTPBaseURL(cfg.RAWGAPIURL) {
		return config{}, errors.New("RAWG_API_URL must be an absolute HTTP or HTTPS URL without credentials")
	}
	return cfg, nil
}

func sameFilePath(first, second string) bool {
	firstAbsolute, firstErr := filepath.Abs(first)
	secondAbsolute, secondErr := filepath.Abs(second)
	return firstErr == nil && secondErr == nil && filepath.Clean(firstAbsolute) == filepath.Clean(secondAbsolute)
}

func (c config) aniListConfigured() bool {
	return c.AniListClientID != "" && c.AniListClientSecret != "" && c.AniListRedirectURL != ""
}

func loadProfileName() (string, error) {
	value, configured := os.LookupEnv("PROFILE_NAME")
	if !configured {
		return "My Library", nil
	}
	value = strings.TrimSpace(value)
	if value == "" || utf8.RuneCountInString(value) > 80 {
		return "", errors.New("PROFILE_NAME must contain between 1 and 80 characters")
	}
	return value, nil
}

func validHTTPBaseURL(value string) bool {
	parsed, err := url.Parse(value)
	return err == nil && parsed.Host != "" && (parsed.Scheme == "http" || parsed.Scheme == "https") &&
		parsed.User == nil && parsed.RawQuery == "" && parsed.Fragment == ""
}

func validateProfileAvatarURL(value string) (string, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return "", nil
	}
	parsed, err := url.Parse(value)
	if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.User != nil {
		return "", errors.New("PROFILE_AVATAR_URL must be an absolute HTTP or HTTPS URL without credentials")
	}
	return parsed.String(), nil
}

func envBool(key string, fallback bool) (bool, error) {
	value := os.Getenv(key)
	if value == "" {
		return fallback, nil
	}
	parsed, err := strconv.ParseBool(value)
	if err != nil {
		return false, errors.New(key + " must be true or false")
	}
	return parsed, nil
}
