# Develop Honne

Honne consists of a Go backend and a React frontend built with Deno and Vite.

## Source Compose

```bash
cp -n .env.example .env
# Edit .env for optional authentication and provider integrations.
docker compose up -d --build
```

Open `http://localhost:7417`. Both source development and published release assets use this localhost-only host port by default.

## Run the processes directly

Use two terminals:

```bash
cd backend
cp -n .env.example .env
# Leave all three AniList OAuth values empty until configuring OAuth.
go run .
```

```bash
cd frontend
cp -n .env.example .env
deno install
deno task dev
```

Open `http://localhost:5173`. Vite proxies `/api` to `http://localhost:7417` by default.

To use another backend development port, update both files:

```dotenv
# backend/.env
PORT=8091

# frontend/.env
VITE_API_PROXY_URL=http://localhost:8091
```

If the source Compose host port changes, update `HONNE_PORT`, `APP_ORIGIN`, and any configured AniList redirect URL together.

## Release tooling

The approved branch model is `dev` → numbered alphas and `main` → numbered
betas, calculated by semantic-release after validation. `release` is the stable
reference; stable publication remains an explicit version-tag operation. The
earlier manual canary format remains supported, but is not the automated path.
See [the release contract](development/releases.md) for bootstrap prerequisites,
commit/merge conventions, dependency audit, publication approval, pinned assets,
and recovery limits. Preparing or publishing images/releases does not update
the feedback or personal installation.

## Validation

Run from the repository root:

```bash
test -z "$(gofmt -l backend/*.go)"
(cd frontend && deno fmt --check src/ vite.config.ts vitest.config.ts)
(cd backend && go vet ./...)
(cd frontend && deno task lint)
(cd frontend && deno task typecheck)
python3 -B -m unittest discover -s .github/scripts -p 'test_*.py'
npm --prefix .github/release ci --ignore-scripts --no-audit --no-fund
npm --prefix .github/release run check
(cd backend && go test -race ./...)
(cd frontend && deno task test)
(cd frontend && deno task build)
docker compose config --quiet
git diff --check
```

### Season progress manual check

Use synthetic Library entries, not production data. With TMDB configured, open
`Edit Library` for a linked series from both its Library card and detail page.
Select `Completed seasons` and verify that episodes equal the sum of regular
seasons from season 1, excluding specials. Only contiguous seasons with known,
positive episode counts and confirmed aired completion are offered. TMDB's last
aired episode and next scheduled season establish completion conservatively;
missing, future, ongoing, or conflicting metadata cannot confirm it. Partial
seasons are not included in the
selected count; their episodes can be entered manually.

Verify that status stays unchanged, direct episode edits still work, and saving
and reopening retains progress. Without season metadata, manual tracking must
remain usable. Check keyboard selection, focus containment, Escape and focus
restoration, plus layout at 320 px, tablet, desktop, and 200% zoom. This shortcut
uses existing episode persistence; it does not store a separate season count or
change the behavior of the Completed status.

### Library cover loading

Library cards use native images with a fixed aspect ratio. The first result is
eager/high-priority; other covers use browser-native lazy loading, which starts
visible and nearby images without fetching the entire collection immediately.
TMDB posters use responsive width variants; Open Library covers use medium/large
density variants. Other providers and custom URLs retain their original URL.
If a size variant fails, the card tries the stored original once, then shows its
media-type fallback. No image URLs are changed in persistence.

Covers still load directly from their providers and use the browser/provider
cache; Honne does not add a local cover cache or make covers available offline.

To check this behavior, use an isolated backend and synthetic Library entries:

- With browser caching disabled and enough rows to extend well below the viewport,
  inspect image requests before scrolling. Distant covers should remain deferred;
  scrolling to them should load them.
- Inspect the selected TMDB/Open Library image at desktop, mobile, and high pixel
  density. Check 320 px, tablet, desktop, and a 200%-equivalent viewport; poster
  proportions, status badges, and keyboard access to details must remain intact.
- Block a resized cover request and confirm that its original URL is tried. Block
  both and confirm the media-type fallback, with no retry loop. Missing covers
  should show the same fallback without making an image request.

## API

All application responses disable caching. When Basic Auth is configured, every route except health checks is protected.

- `GET /api/health`: health check
- `GET /api/auth/check`: reverse-proxy authentication check
- `GET /api/profile`: public Library profile and current custom image URLs
- `GET /api/profile/banner`: read the local custom banner
- `PUT /api/profile/banner`: store a validated local image (JPEG, PNG, WebP, or GIF; maximum 8 MiB)
- `DELETE /api/profile/banner`: restore the bundled default banner
- `GET /api/profile/avatar`: read the local custom profile picture
- `PUT /api/profile/avatar`: store a validated local image (JPEG, PNG, WebP, or GIF; maximum 4 MiB)
- `DELETE /api/profile/avatar`: restore the configured or built-in profile picture
- `GET /api/favorites`: read the ordered favorite media IDs
- `PUT /api/favorites`: replace ordered favorites with unique Library IDs, without a nine-title limit
- `GET /api/top-nine`: read the independently ordered 3×3 selection
- `PUT /api/top-nine`: choose up to nine saved favorites per media type for 3×3 images
- `GET /api/media`: list the collection
- `POST /api/media`: add media
- `PATCH /api/media/{id}`: update media
- `DELETE /api/media/{id}`: delete media
- `POST /api/media/{id}/refresh-metadata`: refresh linked catalog metadata
- `GET /api/activity`: list recent activity (`?limit=30`, maximum 100)
- `GET /api/backup`: download a restorable snapshot without AniList credentials
- `POST /api/backup/preview`: validate and summarize a portable backup
- `POST /api/backup/restore`: explicitly replace the current snapshot after preview
- `GET /api/discovery/search?type=anime&q=bebop&page=1`: search one catalog
- `GET /api/discovery/global?q=bebop`: search all available catalogs
- `GET /api/discovery/detail?provider=rawg&type=game&id=3498`: load one game's full catalog metadata
- `GET /api/discovery/detail?provider=anilist&type=anime&id=21366`: load exact AniList metadata, alternative titles, and related media
- `GET /api/import/anilist?username=example`: preview a public AniList library
- `POST /api/import/anilist`: import or reconcile selected entries
- `GET /api/integrations/anilist`: connection and queue status
- `GET /api/integrations/anilist/connect`: begin OAuth
- `GET /api/integrations/anilist/callback`: OAuth callback
- `DELETE /api/integrations/anilist`: disconnect (`?discardPending=true` abandons queued work)
- `POST /api/integrations/anilist/retry`: retry queued jobs now

SQLite is the operational store at `SQLITE_PATH` (`data/honne.db` by default). When the database is absent, a non-empty legacy `DATA_PATH` (`data/media.json`) using an unversioned array or supported versioned snapshot is validated and imported transactionally at startup. The JSON source remains unchanged.
