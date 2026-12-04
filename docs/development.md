# Develop Honne

Honne consists of a Go backend and a React frontend built with Deno and Vite.

## Source Compose

```bash
cp -n .env.example .env
# Edit .env for optional authentication and provider integrations.
docker compose up -d --build
```

Open `http://localhost:7417`. Both source development and published release
assets use this localhost-only host port by default.

### Owner feedback instance

The owner selected the existing sample-data source instance on port **7417** as
the default place to test private Library/UI changes. After implementation and
validation, rebuild and update that instance rather than leaving the owner to
test only a separate synthetic preview. Preserve the existing collection,
favorites, 3×3, appearance, Activity, preferences, and integration state. Do not
reset or reseed its volume to demonstrate a feature.

Verify the actual Compose project, port binding, and data mount before changing
containers. The currently verified source project is `honne`, with backend and
frontend services and the `honne_honne-data` volume. Build first, retain the old
images and a portable backup, and use a stopped-volume backup for schema
upgrades. Rehearse migrations on a copy and verify data before making the new
frontend available. A failed upgrade must not be recovered by starting an old
binary against an upgraded database or by overwriting edits made after the
updated frontend became available.

Update only the source services; do not run a broad `down`, remove volumes, or
recreate unrelated projects. The personal release on **18473**, its Tailscale
service, community demos, and any remote instance require separate
authorization. Do not enable community publication or external synchronization
as a side effect of updating the feedback instance. Local feedback updates do
not authorize push, releases, or production deployment.

Isolated synthetic environments remain appropriate for destructive tests,
migration rehearsals, security boundaries, and the optional community hub. They
supplement rather than replace owner-facing feedback on 7417.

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

Open `http://localhost:5173`. Vite proxies `/api` to `http://localhost:7417` by
default.

To use another backend development port, update both files:

```dotenv
# backend/.env
PORT=8091

# frontend/.env
VITE_API_PROXY_URL=http://localhost:8091
```

If the source Compose host port changes, update `HONNE_PORT`, `APP_ORIGIN`, and
any configured AniList redirect URL together.

## Optional community hub

`hub/backend` and `hub/frontend` are independent Go and React modules using the
same approved stack and module guidelines. They never mount private Library
data. Use
[the isolated Compose demo](community.md#try-two-isolated-libraries-and-one-hub)
for end-to-end work rather than the running owner's volume.

Validate the hub separately with `go vet ./...` and `go test -race ./...` from
`hub/backend`, and `deno fmt --check src/ vite.config.ts vitest.config.ts`,
`deno task lint`, `deno task typecheck`, `deno task test`, and `deno task build`
from `hub/frontend`. Run frontend suites sequentially. The complete
[validation contract](agents/validation.md) includes both applications.

### Read-only list sharing

Private list **Share list** controls and the hub's `/l/{slug}#{readKey}` page
work independently of public profiles. Use isolated synthetic data for
publication, recovery and destructive tests. Do not enable sharing on the
owner's feedback or personal instance merely to demonstrate the feature.
See the [sharing contract and API](product/list-sharing.md) and the
[completed local validation/upgrade record](development/list-sharing-validation.md).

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
seasons are not included in the selected count; their episodes can be entered
manually.

Verify that status stays unchanged, direct episode edits still work, and saving
and reopening retains progress. Without season metadata, manual tracking must
remain usable. Check keyboard selection, focus containment, Escape and focus
restoration, plus layout at 320 px, tablet, desktop, and 200% zoom. This
shortcut uses existing episode persistence; it does not store a separate season
count or change the behavior of the Completed status.

### Personal list index and details

Use the owner's sample collection on 7417 for UI feedback; do not reset it or
insert example lists automatically. Destructive and persistence tests continue
to use isolated fixtures. Open Lists in Library section navigation. Verify the
private index, name/description search, cover compositions, media formats,
membership counts, empty-search recovery, and retained rows after refresh
errors (list reloads after a Library update; the index has no manual refresh
action). Check the inline search clear button and its focus restoration. Open an
existing list and verify its dedicated heading, description, editing actions,
saved manual order, filtered counts, and All lists return path.
The profile banner should remain on ordinary Library, not on the index or list.

The list detail uses a cover-first grid without the ordinary Library sidebar.
Search and sort share a toolbar on desktop and wrap on narrow screens. Filters
start collapsed at every viewport size; expand them by keyboard, verify the
active-filter count remains visible when collapsed, and use Escape from the
panel to close it and restore focus to Filters. Collapsing must retain selected
filters. The ordinary Library keeps its visible sidebar.

Check media/status/search combinations, alternative sorting, Clear filters
without losing list selection, All lists, All titles from the index, and return
from media details. Reload `#lists`, `#library/list?list=<id>`, and old
`#lists/<id>` links; the latter should canonicalize without adding history or
dropping OAuth query feedback. Missing or unavailable selected lists must not
fall back to the full collection.

Exercise index links by keyboard, page focus, and browser back/forward. Verify
editor Escape, Tab containment, focus restoration, keyboard ordering,
failed-save drafts, confirmed deletion back to the index, and cancellation after
navigation. Use isolated fixtures for mutations; do not create example lists in
the owner's sample collection. Check 320 px, tablet, desktop, and a
200%-equivalent viewport for page overflow, readable rows/cards, and dialog
usability. Automated interaction tests do not replace those
browser/screen-reader checks.

The original navigation-only integration left JSON 13 / SQLite 8 data and APIs
unchanged and required only a frontend update. The later independent
list-sharing feature uses JSON 14 / SQLite 9 and requires the documented
backend migration/backup sequence. A frontend-only rollback must not restore or
downgrade the database.

### Library cover loading

Library cards use native images with a fixed aspect ratio. The first result is
eager/high-priority; other covers use browser-native lazy loading, which starts
visible and nearby images without fetching the entire collection immediately.
TMDB posters use responsive width variants; Open Library covers use medium/large
density variants. Other providers and custom URLs retain their original URL. If
a size variant fails, the card tries the stored original once, then shows its
media-type fallback. No image URLs are changed in persistence.

Covers still load directly from their providers and use the browser/provider
cache; Honne does not add a local cover cache or make covers available offline.

To check this behavior, use an isolated backend and synthetic Library entries:

- With browser caching disabled and enough rows to extend well below the
  viewport, inspect image requests before scrolling. Distant covers should
  remain deferred; scrolling to them should load them.
- Inspect the selected TMDB/Open Library image at desktop, mobile, and high
  pixel density. Check 320 px, tablet, desktop, and a 200%-equivalent viewport;
  poster proportions, status badges, and keyboard access to details must remain
  intact.
- Block a resized cover request and confirm that its original URL is tried.
  Block both and confirm the media-type fallback, with no retry loop. Missing
  covers should show the same fallback without making an image request.

## API

All application responses disable caching. When Basic Auth is configured, every
route except health checks is protected.

- `GET /api/health`: health check
- `GET /api/auth/check`: reverse-proxy authentication check
- `GET /api/profile`: local Library appearance and current custom image URLs
  (not the community profile)
- `GET /api/profile/banner`: read the local custom banner
- `PUT /api/profile/banner`: store a validated local image (JPEG, PNG, WebP, or
  GIF; maximum 8 MiB)
- `DELETE /api/profile/banner`: restore the bundled default banner
- `GET /api/profile/avatar`: read the local custom profile picture
- `PUT /api/profile/avatar`: store a validated local image (JPEG, PNG, WebP, or
  GIF; maximum 4 MiB)
- `DELETE /api/profile/avatar`: restore the configured or built-in profile
  picture
- `GET /api/favorites`: read the ordered favorite media IDs
- `PUT /api/favorites`: replace ordered favorites with unique Library IDs,
  without a nine-title limit
- `GET /api/top-nine`: read the independently ordered 3×3 selection
- `PUT /api/top-nine`: choose up to nine saved favorites per media type for 3×3
  images
- `GET /api/lists`: read private lists and ordered Library memberships
- `GET /api/lists/{id}`: read one private list
- `POST /api/lists`: create a named selection of existing Library titles
- `PUT /api/lists/{id}`: replace list name, description, and ordered memberships
- `DELETE /api/lists/{id}`: remove only the list, not its Library titles
- `GET /api/media`: list the collection
- `POST /api/media`: add media
- `PATCH /api/media/{id}`: update media
- `DELETE /api/media/{id}`: delete media
- `POST /api/media/{id}/refresh-metadata`: refresh linked catalog metadata
- `GET /api/activity`: list recent activity (`?limit=30`, maximum 100)
- `GET /api/backup`: download a restorable snapshot without AniList/community
  credentials
- `POST /api/backup/preview`: validate and summarize a portable backup
- `POST /api/backup/restore`: explicitly replace the current snapshot after
  preview
- `GET /api/discovery/search?type=anime&q=bebop&page=1`: search one catalog
- `GET /api/discovery/global?q=bebop`: search all available catalogs
- `GET /api/discovery/detail?provider=rawg&type=game&id=3498`: load one game's
  full catalog metadata
- `GET /api/discovery/detail?provider=anilist&type=anime&id=21366`: load exact
  AniList metadata, alternative titles, and related media
- `GET /api/import/anilist?username=example`: preview a public AniList library
- `POST /api/import/anilist`: import or reconcile selected entries
- `GET /api/integrations/anilist`: connection and queue status
- `GET /api/integrations/anilist/connect`: begin OAuth
- `GET /api/integrations/anilist/callback`: OAuth callback
- `DELETE /api/integrations/anilist`: disconnect (`?discardPending=true`
  abandons queued work)
- `POST /api/integrations/anilist/retry`: retry queued jobs now
- `GET /api/public-profile`: safe publication configuration and
  confirmed/pending state
- `POST /api/public-profile/preview`: review the allowlisted projection and
  obtain a short-lived consent receipt
- `POST /api/public-profile/activate`: durably queue invitation-based activation
  after preview
- `PUT /api/public-profile`: confirm a new preview and save the sharing policy
- `POST /api/public-profile/retry`: retry the saved operation without applying
  unsaved UI edits
- `POST /api/public-profile/recover`: explicitly reconcile/rotate ownership
  after a fresh preview
- `POST /api/public-profile/recovery-key`: explicit private attachment download,
  never a normal status field
- `DELETE /api/public-profile`: queue removal; only a matching durable hub
  receipt confirms it
- `GET|PUT|DELETE /api/public-profile/avatar`: separate public-avatar
  draft/publication, not private appearance reuse

Community mutations require `X-Honne-Public-Profile: 1` and a valid
same/configured-origin request. Status includes `pendingAction` and
`handleLocked` so the UI can safely resume paused creation/recovery/removal
without replacing unresolved credentials. The separate hub exposes only
`/api/public/*` anonymous reads and authenticated `/api/publisher/*` writes; its
CLI owns invitation issuance and moderation. See
[community operations](community.md).

SQLite is the operational store at `SQLITE_PATH` (`data/honne.db` by default).
When the database is absent, a non-empty legacy `DATA_PATH` (`data/media.json`)
using an unversioned array or supported versioned snapshot is validated and
imported transactionally at startup. The JSON source remains unchanged.
