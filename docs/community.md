# Honne community

The optional community hub is a separate website, database, and deployment. Private Honne remains your collection manager. Browsing profiles needs no account or login; publishing requires an invitation, explicit private Settings consent, and backend-held ownership credentials.

This source feature is not an authorization to publish an existing Library or deploy Internet hosting. The local rehearsal below uses separate synthetic databases; it does not read or migrate the normal `honne-data` volume.

## Try two isolated Libraries and one hub

From the repository root:

```bash
docker compose --env-file hub/demo.env -p honne-community-demo \
  -f hub/compose.yaml -f hub/demo.compose.yaml up -d --build
```

- First private Library: http://localhost:17617
- Second private Library: http://localhost:17618
- Public community: http://localhost:17619

These services bind only to localhost. Demo HTTP is explicitly enabled on this trusted local network; no real credentials, existing backups, provider tokens, or owner data are copied. The project creates its own `hub-data`, `demo-library`, and `demo-library-two` volumes. Do not combine the demo overlay with the root or release Compose files.

Create a one-use invitation without printing the secret to application logs:

```bash
umask 077
mkdir -p "$HOME/honne-community-secrets"
docker compose --env-file hub/demo.env -p honne-community-demo \
  -f hub/compose.yaml -f hub/demo.compose.yaml exec -T hub-backend \
  hub invite --out /tmp/invite-reader.txt
docker compose --env-file hub/demo.env -p honne-community-demo \
  -f hub/compose.yaml -f hub/demo.compose.yaml cp \
  hub-backend:/tmp/invite-reader.txt "$HOME/honne-community-secrets/invite-reader.txt"
docker compose --env-file hub/demo.env -p honne-community-demo \
  -f hub/compose.yaml -f hub/demo.compose.yaml exec -T hub-backend \
  rm /tmp/invite-reader.txt
```

Open the invitation file privately and paste its code into the private Library's public-profile Settings area. Invitations expire after seven days by default and are consumed atomically; create a new file/code for the second participant. Never commit an invitation or recovery key. Creation rejects taken handles instead of attaching another person's profile.

Add some titles in each demo Library, choose a public name/handle and an explicit public avatar, select the sharing policy, review the actual preview, then confirm publication. Sharing starts disabled. Download the recovery key after activation and keep it outside portable backups. A profile appears in community discovery only after the hub confirms a complete snapshot.

Stop the demo without deleting data:

```bash
docker compose --env-file hub/demo.env -p honne-community-demo \
  -f hub/compose.yaml -f hub/demo.compose.yaml down
```

Never add `--volumes` unless intentionally deleting these demo databases. Restarting the same project preserves them.

## What is public

Titles, types, permitted normalized cover images, the chosen public name, optional bio/avatar, and the last confirmed publication time. Status, rating, and favorites are separate opt-ins. Whole-collection mode explicitly includes future entries; selected-entry mode keeps future entries private until selected. Favorites and every public count/search result are intersected with the published collection.

Progress, private notes, Activity/history, provider accounts and integration IDs/jobs, credentials, backups, and private collection totals are never part of the public projection. The public identity/avatar is not inherited from private appearance settings. Publication uses an allowlisted snapshot, not a serialized Library or backup with fields removed.

Local saves and queued publication are one transaction. Network/image work runs outside the Library lock. Unchanged private-only fields neither enqueue publication nor change public timestamps. Pending/failed/removing states are not publication confirmations. During hub downtime the private Library remains usable; during private-instance downtime the last accepted public snapshot remains visible.

## Run the hub separately

```bash
cp -n hub/.env.example hub/.env
chmod 600 hub/.env
# Set HUB_PUBLIC_ORIGIN to your real HTTPS origin and configure its HTTPS proxy.
docker compose --env-file hub/.env -p honne-community -f hub/compose.yaml \
  up -d --build
```

`HUB_PUBLIC_ORIGIN` must be a canonical origin without credentials, query, fragment, or path. `HUB_PORT` defaults to localhost port 17619. `HUB_ALLOW_HTTP=false` is the production default; only the isolated demo opts into HTTP. Backend publication/read APIs and stored image BLOBs share a hub-owned SQLite database; no public request is forwarded to a private Honne or catalog provider. The backend is not exposed on a host port.

The dedicated `hub-proxy` network reserves `HUB_PROXY_IP` (Nginx) and `HUB_API_IP` (Go) inside `HUB_PROXY_SUBNET`. Change all three if the subnet overlaps an existing network. Separate hub projects need separate subnets; stop the demo before starting another deployment on its default ports/subnet. Go trusts only the configured Nginx IP via `TRUSTED_PROXY_CIDRS`; direct peers cannot spoof `X-Real-IP`. Nginx overwrites that header with its established client address so one visitor cannot consume everyone's per-client allowance.

When a separate proxy terminates HTTPS, copy `hub/trusted-proxy.conf` outside the source tree, configure `set_real_ip_from` for ONLY that proxy's real address/network, `real_ip_header X-Forwarded-For`, and `real_ip_recursive on`, then set `HUB_TRUSTED_PROXY_CONFIG` to that absolute filename. The outer proxy must overwrite untrusted incoming forwarding headers. Never use a trust-all CIDR. Without that explicit trust, the outer proxy is correctly treated as one client rather than accepting spoofable headers.

Configure private Honne with `PUBLIC_HUB_URL=https://community.example.com` (hub origin, not a profile URL) and leave `PUBLIC_HUB_ALLOW_HTTP=false`. Empty URL disables the capability. HTTPS is required for production publication, and private management must retain its authentication/HTTPS or trusted-network boundary. Merely configuring the URL does not consent to share. An unreachable optional hub does not break private startup or local CRUD; invalid configuration fails startup.

The private Docker frontend resolves backend addresses dynamically, so recreating a backend cannot leave it proxying to a stale container IP. Its request envelope is 32 MiB to admit portable restores; backend routes still enforce their narrower limits, including 2 MiB and four million pixels for public avatar input.

The direct hub executable uses `PORT`, `SQLITE_PATH`, `PUBLIC_ORIGIN`, `PUBLIC_ALLOW_HTTP`, and optional `TRUSTED_PROXY_CIDRS` (empty by default, strict comma-separated CIDRs). A trusted local development example, from `hub/backend`, is `PORT=17620 SQLITE_PATH=./data/hub.db PUBLIC_ORIGIN=http://localhost:17619 PUBLIC_ALLOW_HTTP=true go run . serve`. In `hub/frontend`, run `deno install --frozen`, then `VITE_API_PROXY_URL=http://localhost:17620 deno task dev --host 127.0.0.1 --port 17619 --strictPort`. Stop the Docker demo first. Direct Go processes are for a trusted development network; use the localhost-bound Compose deployment and HTTPS edge for hosting.

## Images and attribution

Public visitors only request hub-controlled, currently referenced assets. Publication prepares bounded JPEG/PNG/GIF input into validated metadata-stripped images before snapshot acceptance; unsupported, unavailable, oversized, or unpermitted images use a title fallback. Avatar upload is an explicit separate public choice. The hub does not fetch participant-supplied URLs, proxy arbitrary images, or load remote fonts/analytics.

Eligible provider cover fetching is HTTPS-only with fixed host/address validation, bounded redirects/time/body/dimensions, and a total preparation budget. Local/manual URLs and private network addresses are not fetched. RAWG artwork is omitted until the required active per-game attribution can be supported. Open Library covers are omitted because its [Covers API guidelines](https://openlibrary.org/dev/docs/api/covers) ask public-facing pages to embed `covers.openlibrary.org` directly, conflicting with this hub's no-visitor-upstream design; separate rehosting permission would require an explicit policy change.

The public site hosts an unmodified [approved TMDB logo](https://www.themoviedb.org/about/logos-attribution) locally and includes the [required attribution](https://developer.themoviedb.org/docs/faq): “This product uses the TMDB API but is not endorsed or certified by TMDB.” TMDB's developer API terms cover noncommercial use with attribution; commercial use requires a separate agreement. Catalog access is not blanket copyright permission for artwork. Before Internet deployment the operator must review current source terms, rehosting permissions and individual takedown obligations; this synthetic rehearsal is not legal clearance or a commercial license. Ordinary private Library image behavior is unchanged.

## Ownership, recovery and deletion

Publication credentials are generated by the private backend before the first remote request and never sent to the UI, URLs, logs, or portable backups. The hub stores SHA-256 verifiers. Snapshot generation/revision checks, idempotency receipts and atomic replacement reject delayed or conflicting writes; the authenticated token selects the profile, not an arbitrary payload ID.

The downloaded recovery key is sensitive. Recover through a new/restored private Honne configured for the same hub: choose the same handle, review its new public projection, provide the saved key, and confirm recovery. Recovery rotates both publication and recovery credentials; old keys and delayed recovery requests cannot regain ownership. Download and save the new recovery key after confirmation: the previous one is no longer valid. No separate community password/email recovery exists. Without a working installation or saved recovery key, ownership is not granted from a claimed handle alone.

A lost acknowledgement is not proof that recovery failed remotely. Honne retains and retries the same unresolved credential tuple instead of replacing it. During later publication outages or a paused restore, an already confirmed key can still be downloaded explicitly; a new, unconfirmed recovery key is never advertised as usable.

Remove the profile from private Settings while connected and wait for confirmed removal. Remote unavailability leaves deletion pending/failed, not silently successful. Removal hides discovery/profile/assets, purges current entries/images and invalidates the publisher generation; delayed jobs cannot recreate it. Fresh explicit recovery and a new snapshot are required to republish. Stopping the private instance, clearing the hub URL, or importing a backup does not erase the last public snapshot. Remove first when possible; use the operator emergency path otherwise.

## Operator moderation

Protected container/server access is the administrative boundary; there is no unauthenticated HTTP admin endpoint:

```bash
docker compose --env-file hub/.env -p honne-community -f hub/compose.yaml \
  exec -T hub-backend hub moderate --handle reader --action suspend
# Same command with --action remove purges/removes and blocks recovery.
# --action restore only unblocks admission; it does not restore deleted images,
# revive old credentials, or republish. Owner recovery + fresh snapshot required.
```

Suspension/removal blocks recovery as well as publication and hides all current assets independently of the private instance. Operators must define admission, abuse reporting, emergency takedown, storage quotas, and backup retention before hosting participants. Rate/request/profile/image limits are enforced by the API, not only the UI. Credential-like request bodies and Authorization headers must not be logged by an external reverse proxy.

After an operator restores admission, private Settings offers explicit preview/recovery even if publication still reports blocked. A moderation purge also records a generation-scoped removal receipt: the retired publisher can confirm that removal without bypassing the ban or deleting a later recovered profile.

## Backup, restore and rollback

The community feature introduced private SQLite schema 7 and portable JSON version 12. Personal lists added schema 8/JSON 13; independent [read-only list sharing](product/list-sharing.md) now uses schema 9/JSON 14 and hub schema 2. Current source accepts versions 1–14 and legacy arrays. Lists stay private unless individually reviewed and shared; this does not create or alter a public profile. Old data starts with sharing disabled. Portable backups retain the paused sharing policy, explicit public avatar and non-authorizing opaque entry-key salt, but exclude publisher/recovery/invitation credentials, list read keys/links, pending publication work and reconstructible image caches. Restoring disarms publication and never adopts donor authority or silently sends imported work. If the destination already has community settings, its identity, policy, avatar and ownership state are retained; donor community settings are used only on an unconfigured destination. Existing remote data stays at its last accepted version; restore is not remote erasure.

An unresolved operation belonging to the destination installation is preserved privately, not discarded: paused creation needs a fresh preview and activation to replay its saved invitation/keys; paused recovery needs a fresh preview and the original recovery key to replay that exact tuple; paused removal needs explicit removal confirmation. A bare retry cannot rearm a restored Library. Ordinary paused profiles require fresh preview/recovery before publishing again. Reconfigure the original hub first if an unresolved binding belongs to a different hub.

For complete private recovery, stop the private backend and preserve its entire data volume with permissions and matching images. It contains live publication/recovery/AniList secrets: encrypt it and restrict access. Preserve pre-upgrade portable and stopped-volume backups before schema upgrades; older binaries cannot read a newer schema. Rollback uses the matching pre-upgrade data and images, never edited schema numbers or an assumed downgrade of a new portable backup.

The hub needs its own backup: stop `hub-backend`, copy `/data` from that service to a protected directory, and start it again. A consistent copy includes ownership verifiers, consumed invitations, retired-credential receipts, moderation/removal tombstones and normalized assets. Restore only with a compatible hub binary while stopped. Private Library backups cannot restore hub state. Rolling a hub back to a backup before a deletion can restore previously published data: reconcile later removals/suspensions before reopening public access. Maintain a defined short retention policy and protect all backup copies. Current deletion cannot erase independent screenshots/downloads or historical backups already outside the service.

## Recorded local validation

Both Go modules passed `go vet ./...` and `go test -race ./...`. The private frontend passed lint, typecheck, build and 238 tests; the community frontend passed formatting, lint, typecheck, build and 10 tests. Root, release, standalone hub and isolated demo Compose configurations were checked.

The running six-container rehearsal used synthetic data only: one selected-entry profile published 28 of 31 local titles; a second whole-Library profile published all nine. Real browser/API checks covered explicit consent, future-entry policy, hidden favorites/counts, private-only edits, search/filter/pagination, owned images without visitor upstream requests, responsive layouts, hub downtime, private-instance downtime, durable retry after restart, owner removal/recovery, consumed-key rejection, moderation and operator-restored admission.

An actual 1,441,103-byte avatar upload and 1,929,605-byte portable restore passed through the private Nginx frontend and Settings UI. Restore paused publication until fresh reviewed recovery; over-limit avatar input returned 413 without changing the saved avatar. A separate authenticated container with no hub configured still accepted local Library CRUD and advertised community as unavailable. The original localhost:7417 installation was not migrated or recreated.
