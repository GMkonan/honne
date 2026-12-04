# Self-hosting Honne

Honne is distributed as versioned backend and frontend container images. A release installation needs only Docker Compose and the release configuration files.

## Install a release

```bash
mkdir -p ~/honne && cd ~/honne
curl -fLO https://github.com/GMkonan/honne/releases/latest/download/compose.yaml
curl -fLO https://github.com/GMkonan/honne/releases/latest/download/env.example
```

Preserve an existing `.env`; `cp -n` creates it only on the first installation:

```bash
cp -n env.example .env
chmod 600 .env
```

Review `.env`, then start Honne:

```bash
docker compose config --quiet
docker compose pull
docker compose up -d
```

Open `http://localhost:7417`. Collection data, activities, pending synchronization jobs, and ID counters are stored transactionally in `/data/honne.db` inside the named `honne-data` volume. Existing installations with `/data/media.json` are imported automatically on the first SQLite start; the source JSON remains unchanged as a pre-migration recovery point.

Useful commands:

```bash
docker compose ps
docker compose logs -f
docker compose pull && docker compose up -d
docker compose down                 # keeps data
docker compose down --volumes       # permanently deletes data
```

Never use `docker compose down --volumes` unless deleting the collection is intentional.

### Experimental pre-releases

The development branch publishes numbered alphas, and `main` publishes numbered
betas after validation. Versions such as `v0.6.0-alpha.1` and
`v0.6.0-beta.1` are illustrative, not announcements. The earlier manually tagged
`v0.6.0-canary.1` format is also supported. None replaces the stable Latest
release used by the installation commands above. Choose an experimental
version explicitly from its exact tag's release assets, not the `latest` URL.
Each Compose pins both images to that same full version. An existing release
Compose also embeds its version; changing `HONNE_VERSION` in `.env` alone does
not switch it to another version. There are no moving `alpha`/`beta` image aliases.

Publishing a prerelease does not update an installation. Before a separately
approved personal update, retain the existing `.env`, volume, port, origin,
provider/OAuth settings, and backups. Experimental versions may migrate data;
returning to an older stable version may require matching pre-update data and
must not silently discard edits made afterward. Follow
[Update and roll back](#update-and-roll-back), and see
[the release contract](development/releases.md) for publication details and the
separately approved branch/bootstrap and dependency-audit prerequisites.

## Configuration

### Profile

```dotenv
PROFILE_NAME=My Library
PROFILE_AVATAR_URL=https://images.example.com/avatar.png
PROFILE_CAT_ENABLED=false
```

The avatar must be an absolute HTTP or HTTPS URL without embedded credentials. Set `PROFILE_CAT_ENABLED=true` to place the decorative Honne cat above the profile image. Invalid profile values stop the backend during startup.

The Library banner is managed from **Settings → Library banner** rather than the environment. Honne accepts a local JPEG, PNG, WebP, or GIF up to 8 MiB, stores it in SQLite, and includes it in portable JSON backups. A 1920 × 520 px image with a centered focal point is recommended. **Restore default** removes only the custom banner and reveals the bundled artwork again. The profile picture can also be uploaded from Settings (recommended 512 × 512 px, up to 4 MiB); resetting it restores the configured `PROFILE_AVATAR_URL` or the built-in profile mark.

### Optional login

Set both values to enable HTTP Basic authentication:

```dotenv
APP_USERNAME=owner
APP_PASSWORD=use-a-long-random-password
```

Leaving both empty disables authentication. Supplying only one makes the backend refuse to start. If a password contains `$`, quote it in the Compose `.env` file, for example `APP_PASSWORD='pa$word'`.

The browser may cache Basic Auth credentials until it is closed. Always use HTTPS when exposing a password outside a trusted private network.

### Discovery providers

Manual tracking does not require provider credentials. Public discovery uses:

- AniList for anime, manga, and light novels, with Kitsu as an automatic fallback;
- Open Library for books;
- TMDB for movies and series;
- RAWG for games.

TMDB discovery requires an API Read Access Token. RAWG game discovery requires a personal API key from [RAWG API Docs](https://rawg.io/apidocs). Open Library recommends identifying requests with a contact email:

```dotenv
TMDB_API_TOKEN=your-api-read-access-token
RAWG_API_KEY=your-rawg-api-key
APP_CONTACT_EMAIL=you@example.com
```

The RAWG free plan requires attribution and active RAWG links wherever its data or images appear; Honne renders that attribution automatically. Provider secrets remain in the backend and are never sent to frontend code. See [AniList synchronization](anilist-sync.md) to configure authenticated list updates.

### Optional community publishing

The community hub is a separate, opt-in deployment, not a public endpoint on
your private Library. Configure `PUBLIC_HUB_URL` with its HTTPS origin, then use
**Settings → Community public profile** to choose and preview what is shared.
No separate public signup/login is required. Keep `PUBLIC_HUB_ALLOW_HTTP=false`
outside the explicit local demo. See [community operations](community.md) for
invitations, recovery keys, image restrictions, takedown, and an isolated demo.


## Download a backup

Use **Settings → Download backup** for a coherent JSON snapshot containing:

- the collection and catalog metadata;
- activity history;
- pending AniList synchronization jobs;
- ordered favorites, independent 3×3 selections, the custom Library banner, and the profile picture;
- persisted ID counters.

The download intentionally excludes AniList OAuth and community publication,
invitation, and recovery credentials. Community settings and non-authorizing
entry mappings restore paused; review consent and recover before publishing.
Reconnect AniList after restoring into a fresh installation.

For a complete operational backup, including SQLite and authorization, stop the
backend and copy its private data directory. It contains live OAuth,
publication, and recovery credentials and must be stored as a secret:

```bash
mkdir -p backup
docker compose stop backend
docker compose cp backend:/data/. ./backup/
docker compose start backend
```

## Restore a downloaded backup

### From Settings

The normal restore path does not require container access:

1. open **Settings → Local-first data** and download the current backup first;
2. disconnect AniList, so imported pending changes cannot run under the wrong account;
3. choose **Import backup** and select a Honne JSON backup;
4. review the title, Activity, and AniList queue counts;
5. confirm **Replace with this backup**.

The backend accepts versioned Honne snapshots v1–v12 and the legacy array format, up to 32 MiB. It validates the entire file before enabling confirmation and replaces Library, Activity, ID counters, favorites, 3×3 selections, Library banner, profile picture, application preferences, and the AniList outbox in one SQLite transaction. A validation or persistence failure leaves the current state unchanged. Community publication is paused: imported credentials/jobs never become authority, and any unresolved destination operation is preserved for explicit reconciliation. Keep the pre-restore download until verified. OAuth authorization is never imported; reconnect only the matching AniList account afterward.

### From the data volume

Use this recovery path when the web interface is unavailable. Restore only into the same or a newer Honne version. Preserve the existing private data directory first. The current database must be moved aside; otherwise it remains authoritative and the restored JSON is intentionally ignored:

```bash
docker compose stop backend
mkdir -p ./pre-restore-data
docker compose cp backend:/data/. ./pre-restore-data/
docker compose run --rm --no-deps --user root --entrypoint sh backend \
  -c 'set -eu; stamp=$(date +%Y%m%dT%H%M%SZ); [ ! -e /data/honne.db ] || mv /data/honne.db /data/honne.db.pre-restore-$stamp; rm -f /data/honne.db-journal /data/honne.db-wal /data/honne.db-shm'
docker compose cp ./honne-backup-YYYYMMDDTHHMMSSZ.json backend:/data/media.json
docker compose run --rm --no-deps --user root --entrypoint sh backend \
  -c 'chown honne:honne /data/media.json && chmod 600 /data/media.json'
docker compose start backend
docker compose logs backend
```

Startup validates and imports `/data/media.json` into a new `/data/honne.db`. Keep the pre-restore copy until the Library, Activity, and pending jobs are verified. The separate authorization file at `/data/anilist-auth.json` remains in place. Pending jobs are account-bound and pause instead of running against a different AniList account.

## Update and roll back

Back up before every important update. Release Compose files from v0.2.0 onward contain the matching immutable backend and frontend image tags, so updating to the latest release does not require discovering or editing a version:

```bash
cd ~/honne
curl -fL \
  https://github.com/GMkonan/honne/releases/latest/download/compose.yaml \
  -o compose.yaml.next
docker compose -f compose.yaml.next config --quiet
mv compose.yaml.next compose.yaml
docker compose pull
docker compose up -d
```

The temporary file keeps the current Compose file intact if the download or validation fails. The existing `.env`, provider credentials, and `honne-data` volume are not replaced. Explicit host-port and `APP_ORIGIN` values are also preserved, so a v0.1.0 installation remains on port 8080 unless both are intentionally changed. New optional settings use Compose defaults; release notes will call out any future setting that requires manual action.

After the containers are healthy, reload every open Honne tab so it uses the frontend contract shipped with the new backend.

### Roll back from a SQLite release

Before switching to a JSON-only backend, use **Settings → Download backup** to preserve the latest SQLite state. The unchanged `/data/media.json` from the original migration does not contain post-migration writes. The current source exports JSON version 13: it can only be restored by a binary that explicitly supports that version. A `.json` extension does not make it compatible with an older release.

For an older binary that cannot read the exported JSON version, use its matching pre-update backup or stopped-volume copy instead. This returns the collection to that recovery point; post-update changes remain only in the current backup and are not automatically converted. Stop the backend, preserve the complete data directory, move `honne.db` aside, restore the compatible snapshot as `/data/media.json`, and only then start the older image. Pending AniList jobs remain account-bound.

After restoring data compatible with the target version, download the Compose asset from that exact tag. The following commands only switch images; they do not restore or convert data:

```bash
ROLLBACK_VERSION=v0.2.0
curl -fL \
  "https://github.com/GMkonan/honne/releases/download/${ROLLBACK_VERSION}/compose.yaml" \
  -o compose.yaml.next
docker compose -f compose.yaml.next config --quiet
mv compose.yaml.next compose.yaml
docker compose pull
docker compose up -d
```

Starting with v0.4.0, the first successful Library write upgrades the snapshot to persistence version 6 so planned rewatch, reread, and replay intent can be stored. A v0.3.x or older backend cannot read that snapshot. Before updating to v0.4.0, download a backup. To roll back afterward, stop the backend, preserve the current data directory, restore the pre-v0.4.0 backup as described in **Restore a downloaded backup**, and only then start the older containers. Starting the older backend without that restore fails safely with an unsupported-version error; it does not rewrite the newer snapshot.

The customization updates use JSON version 8 and SQLite schema version 3. Schema upgrades run transactionally: version 1 adds favorites and banner storage, then version 2 adds profile-picture storage. Before installing a release containing these changes, download a portable backup and copy the stopped data volume. Older backends do not understand the newer schema or JSON contract. Rolling back requires the pre-update volume or pre-update JSON backup; it intentionally does not discard favorites or images to manufacture an older snapshot.

The Overview/favorites update uses SQLite schema 5 and JSON 10. Favorites no longer have a nine-title limit; a separate ordered 3×3 selection is chosen from favorites, with up to nine per type. Existing favorites initialize both selections on upgrade. Preserve a portable pre-update backup, a stopped-volume copy, and matching images before applying it: older images cannot open the new schema or portable format. See [the source upgrade plan](development/overview-favorites.md).

The configurable start-page update uses SQLite schema 6 and JSON 11. Choose
**Settings → Start page → Initial tab** and save to apply Overview, Library,
Monthly Log, or Activity as the root landing page on every device. Explicit page
links are not redirected. Existing stores and older backups default to Overview;
new backups include the saved choice. This upgrade also requires pre-update
portable/volume backups and matching images for rollback. See
[the start-page upgrade plan](development/start-page.md).

The community update uses SQLite schema 7 and JSON 12, including private
publication state even when the optional hub is disabled. Preserve a portable
pre-update backup, a stopped-volume copy, and matching images before upgrading.
Older images cannot read the new schema/portable contract; use matching
pre-update data for rollback. Public hub state has an independent backup and
removal history: see [the community recovery guide](community.md#backup-restore-and-rollback).

The personal-list update uses SQLite schema 8 and JSON 13. Existing installations
start with no personal lists; portable backups retain list metadata, ordered
memberships, and the list-ID counter. Restoring an older backup removes current
lists along with replacing the rest of the Library. Lists remain private and do
not automatically publish through an enabled community profile. Before applying
this update, retain a portable backup, stopped-volume copy, and matching old
images. Rollback requires that pre-update data; older images cannot read the
new schema or preserve newly created lists. See
[the personal-list scope and compatibility plan](product/personal-lists.md).

The independent list-sharing update uses **SQLite schema 9 / JSON 14**, with
**hub schema 2**. Sharing remains off after migration and does not create a
public profile. An operator-configured `PUBLIC_HUB_URL`, admission invitation,
reviewed preview and explicit per-list consent are required before publication.
Portable backups exclude writer/recovery credentials and list read links;
restore pauses sharing but does not erase existing hub copies. Preserve matching
pre-upgrade images and a stopped-volume backup for rollback. See the
[sharing contract](product/list-sharing.md) and
[migration/rollback validation](development/list-sharing-validation.md).


Do not use the simple image-only rollback sequence for v0.1.0 either. Its Compose asset predates embedded image tags, and its backend cannot read the persistence-v5 snapshot written by v0.2.0. Before validating or starting v0.1.0:

1. locate the matching pre-v0.2.0 JSON backup;
2. set `HONNE_VERSION=v0.1.0` in `.env`;
3. download and validate the v0.1.0 Compose asset;
4. pull the v0.1.0 images without starting them;
5. stop the current backend and preserve its data directory;
6. restore the matching backup while the backend remains stopped;
7. replace the Compose file and start v0.1.0.

```bash
ROLLBACK_VERSION=v0.1.0
BACKUP=./honne-backup-before-v0.2.0.json
# Set HONNE_VERSION=v0.1.0 in .env before continuing.
test -f "$BACKUP"
curl -fL \
  "https://github.com/GMkonan/honne/releases/download/${ROLLBACK_VERSION}/compose.yaml" \
  -o compose.yaml.next
docker compose -f compose.yaml.next config --quiet
docker compose -f compose.yaml.next pull
docker compose stop backend
mkdir -p ./pre-rollback-data
docker compose cp backend:/data/. ./pre-rollback-data/
docker compose cp "$BACKUP" backend:/data/media.json
docker compose run --rm --no-deps --user root --entrypoint sh backend \
  -c 'chown honne:honne /data/media.json && chmod 600 /data/media.json'
mv compose.yaml.next compose.yaml
docker compose up -d
```

Do not combine an older image with a newer Compose file or start v0.1.0 before restoring compatible data.

## Migrate a source installation

A source checkout may use a Compose-prefixed volume such as `lists_honne-data`. Stop the old backend before mounting that volume in a standalone release; process-local locks do not protect against two backend containers writing concurrently.

```bash
# Run in the source checkout after downloading a backup.
docker compose down

# Run in the standalone release directory after setting this in .env:
# HONNE_DATA_VOLUME=lists_honne-data
docker compose up -d
```

Alternatively, keep `HONNE_DATA_VOLUME=honne-data` and restore a downloaded JSON backup into the new volume.

## Private-network and public access

The release binds to localhost by default. For a different local port, update both values:

```dotenv
HONNE_PORT=127.0.0.1:8123
APP_ORIGIN=http://localhost:8123
```

When AniList OAuth is enabled, its registered redirect URL and `ANILIST_REDIRECT_URL` must use the same host and port.

For remote access, prefer a private network such as Tailscale. A public deployment must use authentication and HTTPS. Put Honne behind a reverse proxy and configure its external origin:

```dotenv
HONNE_PORT=127.0.0.1:7417
APP_ORIGIN=https://lists.example.com
```

Proxy `https://lists.example.com` to `http://127.0.0.1:7417`. `APP_ORIGIN` is also the destination after the AniList OAuth callback.

## Install on a phone

When Honne is reached through a stable HTTPS address, it can be installed as a standalone app without publishing the private instance to the internet. Open that address on the phone, then:

- on Android, use the browser's **Install app** action;
- on iPhone or iPad, use Safari's **Share → Add to Home Screen** action.

Install from the address that will remain available, including any nonstandard port. An installation through Tailscale remains private to the tailnet, but the phone must be connected to Tailscale and the Honne host and containers must be running.

The installed app is currently network-dependent. It does not cache the Library for offline access and does not queue offline changes.
