# Read-only list sharing without a public profile

## Status and delivery boundary

On 2026-12-04, the owner approved proceeding with read-only, unlisted list
sharing and explicitly selected **no public-profile requirement**. Recipients
need neither Honne nor an account. The owner will prepare a domain later.

The source implementation now includes the private consent dialog, independent
publisher/outbox, and the hub's capability-protected read-only page. Local
contract and migration/rollback rehearsals use synthetic data only. Domain
setup, Internet exposure, publication of existing personal data, pushes and
releases remain separate owner decisions. The personal release is not updated.

## First slice

- Share one existing private list through an unlisted browser link. Do not
  create, activate or list a public profile as a side effect.
- Publish only the chosen list's name, description, ordered titles, types and
  permitted covers. Status and rating are per-list opt-ins, off by default.
  Exclude private notes, progress, Activity, integration state, private profile
  information, other lists and the rest of the Library.
- Preview the exact public content before activation. Explain that subsequent
  edits and future titles added to this list will update its shared page.
- Keep the public view read-only, with the selected horizontal layout, saved
  order and title search. Do not include fake editing/collaboration controls.
- Allow copying the confirmed link, retrying failed publication, renewing the
  link, and disabling sharing. Confirm remote success before reporting it.
- Keep existing private list editing usable while the hub is unavailable.

Unlisted is not friend-only: anyone who receives the link can read and forward
it. Revocation prevents future authorized reads; it cannot recall screenshots or
previously downloaded content. Invitations to edit, accounts for readers,
friend-specific access, comments and collaborative lists remain outside this
first slice.

## Implemented ownership and publication design

Extend the existing Go/SQLite/React hub rather than exposing private Honne. Use
a dedicated, nonpublic list-publisher identity, independent of community profile
activation. Preserve operator-controlled admission; do not turn the hub into
anonymous writable storage. Initial connection can use an operator invitation
without requiring a public handle or a public profile.

One private publisher controls its lists through backend-held credentials and a
separately downloadable recovery key. Neither credential grants anonymous viewer
access or appears in a public URL. Reuse the existing secure generation,
hashed-verifier, durable retry, recovery and admission patterns, not the
assumption that every publisher must have a public profile. Invitation use must
be atomic and exclusive across profile and list-publisher registration.

Each shared list has its own opaque identifier and independently renewable read
capability. Links carry the read key in the URL fragment; the viewer
sends it in an authorization header to list and asset read endpoints. Do not
place read secrets in access-log paths or query strings. Serve covers through
the same currently authorized list capability, not through unrestricted asset
URLs. Use no third-party scripts or visitor-side provider requests.

Build a separate allowlisted list snapshot. Preserve explicit membership order
in validation, storage and the content digest: the existing profile snapshot's
canonical key sorting is not a substitute for curated list order. Prepare only
permitted covers through the current bounded image pipeline; unsupported or
unavailable covers use a real fallback. Existing image permissions and
attribution requirements are not broadened.

Persist policy, unresolved operations and credentials before network I/O. Local
list/Library edits and publication work commit atomically; network and image
work run outside the store lock. Bind work to the hub, publisher, ownership
generation, list and policy revision. Coalesce superseded snapshots; make
retries idempotent and reject stale updates, rotations and deletions.
Private-only changes must not enqueue publication or change public timestamps.

The hub stores the last accepted public copy. Readers never contact the private
instance. Pending or failed removal/rotation must explicitly say that the old
link may still work until the hub confirms the operation. Confirmed removal must
also reject old asset reads and delayed publication work.

## Compatibility and rollback

The pre-upgrade versions were private JSON 13, private SQLite 8 and hub SQLite 1.
This implementation uses **JSON 14, private SQLite 9 and hub SQLite 2**. Source
accepts portable JSON versions 1–14 and legacy arrays.

- Use additive store-owned tables/state for list-publisher ownership, per-list
  policy/bindings, publication work and hub projections. Preserve collection,
  list and community identities, ordering and counters. No public-profile data
  becomes public-list data implicitly.
- Existing installations and old backups upgrade with sharing disabled. Do not
  arm a worker, consume an invitation or publish anything during migration.
- Portable backups retain only paused policy and non-authorizing mappings.
  Exclude publisher/recovery credentials, viewer read keys/URLs and replayable
  work. Restore must not transfer ownership or silently republish lists.
- Recovery is an explicit proof-and-consent operation. Preserve uncertain
  credential tuples across lost acknowledgements; retire old generations and
  require review before resuming publication after restore. Lost local link
  secrets require deliberate link renewal, not server recovery of plaintext.
- Rehearse migration, restart, restore and failures on synthetic data and
  database copies first. Before any source-backend upgrade, retain matching
  images, validate a portable backup and take a stopped-volume backup.
- Roll back code together with the matching pre-upgrade database copy. Never run
  an older binary against a newer schema, edit schema numbers, or overwrite
  owner edits made after an upgraded frontend becomes available.
- Database rollback cannot undo a remote disclosure. If any real sharing is
  later enabled, reconcile confirmed remote removals and ownership separately;
  do not replay stale work from a restored backup.

No dependency, external account service or obligatory hosted dependency was
added. Reassess any such requirement with the owner before adding it.

## Validation and delivery sequence

1. Implement hub ownership, authenticated publication, capability-protected
   list/assets reads, and additive migration with synthetic tests.
2. Add private store policy/outbox, preview/activation, worker, recovery and
   portable-backup behavior. Keep existing community publication independent.
3. Add private Share controls and the hub's read-only list page. Use named
   keyboard controls, real pending/error states and safe clipboard/download
   feedback; never show a draft link as confirmed publication.
4. Test authorization boundaries, profile independence, cross-publisher denial,
   curated ordering, field opt-ins, no private-field leakage, lost responses,
   idempotent retries, revocation/rotation races, stale workers, asset access,
   hub downtime, restart, backup/restore and migration rollback.
5. Run the full workspace contract and an isolated local end-to-end demo using
   synthetic Libraries, a private list publisher and the hub. Do not activate
   sharing for the owner's existing collection to demonstrate the feature.
6. Review the migration rehearsal before updating the 7417 feedback backend.
   Preserve its data and keep sharing disabled. Do not update 18473.

Domain/TLS configuration and public deployment are a later owner-led delivery.
Prepare configurable origins rather than hardcoding a future domain. No public
deployment, real invitations/credentials, personal data publication or remote
delivery is part of the initial local rehearsal.

## Private and hub API contracts

Private mutations require `X-Honne-List-Sharing: 1`, same-origin confirmation,
and the instance's existing authentication. Responses are non-cacheable.

- `GET /api/list-sharing`: availability, confirmed/pending states and confirmed
  links, never writer/recovery credentials.
- `POST /api/lists/{id}/sharing/preview`: `{shareStatus, shareRating}`; returns
  the ordered projection and a five-minute, content-bound confirmation receipt.
- `POST /api/lists/{id}/sharing`: `{previewToken, inviteCode, renewLink}`;
  durably queues activation, policy change or rotation. An invitation is needed
  only for initial publisher registration, not a public handle/profile.
- `POST /api/lists/{id}/sharing/retry` and `DELETE /api/lists/{id}/sharing`:
  empty bodies; queued work is not a remote success acknowledgement.
- `POST /api/list-sharing/recovery-key`: empty body; downloads the private
  `honne-list-sharing-recovery-v1` file after confirmed ownership.
- `POST /api/list-sharing/recover`: `{publisherId, recoveryKey}`; retires all
  existing list links on the hub and pauses each list for new consent.

The hub's `/api/list-publisher/register`, `/recover`, `/status`, `/assets` and
`PUT /lists/{slug}` endpoints are server-to-server. Public viewers call only
`GET /api/public/lists/{slug}` and its `/assets/{assetId}` endpoint, using
`Authorization: Bearer <readKey>`. No read key is accepted in a query string.
The page route is `/l/{slug}#{readKey}`; search/pagination preserve its fragment.
Unlisted pages are marked noindex, suppress request-path access logs, use no
third-party scripts and render protected covers from authenticated blob reads.

Operator moderation uses `hub moderate-lists --publisher <id> --action
suspend|remove|restore`. Restoring admission does not revive old credentials or
links: the owner must recover explicitly. Invitations are consumed exclusively
across profile registration and independent list-publisher registration.

Deleting a private list also queues remote removal, without making the local
delete depend on hub availability. The deletion dialog warns that the old link
can remain readable until confirmation. A deleted list's durable sharing record
remains in `GET /api/list-sharing`; if bounded retries are exhausted, an operator
can retry through `POST /api/lists/{deletedId}/sharing/retry` with the normal
private authentication and confirmation header. That endpoint intentionally
does not require the private list to still exist. The current per-list dialog
is no longer reachable after deletion, so use the API for this reconciliation.

## Recorded validation

On 2026-12-04, both Go modules passed vet and full race suites. Frontend checks
passed formatting, lint, strict typecheck, tests and production builds. The
complete workspace contract also passed release-tooling tests, the unfiltered
npm audit with zero findings, Python workflow tests and Compose validation.

The isolated real-service rehearsal verified ordered publication and digest
agreement, no public profile/directory entry, private-field exclusion, automatic
updates, optional-field consent, link/asset rotation and revocation, hub outage,
restore pausing, ownership recovery and fresh consent. Unit regressions cover
lost acknowledgements, failed persistence, stale work, cross-owner rejection,
invitation isolation, bounded inputs and moderation.

Old and new binaries were exercised against synthetic SQLite copies. Private
8/13 → 9/14 preserved exact backup content except the version; hub 1 → 2 kept
the existing public profile/timestamp. Both restarted successfully. Matching
old binaries reopened pre-upgrade database copies with identical API results.

The [validation and delivery record](../development/list-sharing-validation.md)
includes browser checks and the backed-up 7417 upgrade. That feedback instance
preserved its existing collection and remains disconnected from a sharing hub;
the personal release on 18473 was not changed.
