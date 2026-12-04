# List-sharing validation and local delivery

## Boundary

Validated on 2026-12-04. Independent, unlisted, read-only list sharing is
implemented without creating or requiring a public profile. Only synthetic
Libraries were published during testing. No public exposure, push, commit,
image/release publication, or personal-release update was performed.

The operator still controls admission through one-use hub invitations. A reader
needs the complete link, including its fragment, but no Honne installation or
account. Anyone with that link can read and forward it; this is not friend-only
access. Domain/TLS and real-data publication are separate owner decisions.

## Automated contract

- Formatting, lint/vet, strict TypeScript checks, production builds and Compose
  configuration checks passed for both applications.
- Both Go modules passed their complete race suites.
- The private frontend passed **323 tests** and the hub frontend **20 tests**.
- Python workflow tooling passed **26 tests**; release tooling passed **22**
  local/stubbed tests on Node 26.14.0. The unfiltered npm audit reported **zero
  vulnerabilities**. No actual release publisher was invoked.
- Behavioral regressions cover preview consent, default-off optional fields,
  malformed responses, cancellation, stale results, paused/overlapping polling,
  focus containment/restoration, ordered pages, protected covers and unavailable
  links. Backend coverage includes lost acknowledgements, persistence failures,
  recovery tuples, ownership fencing, invitation exclusivity, quotas,
  moderation, portable sanitization and transactional migration failure.

## Isolated real-service rehearsal

The temporary project `honne-list-sharing-check` used separate data volumes and
loopback-only frontend ports 19417/19418. Backends used an internal-only network;
no owner data, provider tokens or personal-instance volumes were mounted.

Verified against real private/hub processes:

- Exact ordered publication and cross-module content-digest acknowledgements.
- No public profile, directory entry, private notes, progress, integration IDs,
  other lists or unselected titles in the shared projection.
- Automatic membership/order changes and explicit status/rating opt-ins;
  private-only changes leave public timestamps and publication work unchanged.
- Confirmed link renewal, capability-protected normalized covers, and old
  list/asset read rejection after renewal or removal.
- Hub downtime does not block private list edits. Removal remains pending until
  remotely confirmed; the UI does not claim immediate revocation.
- Restore pauses publication without adopting donor authority. Recovery retires
  old generations/links and requires fresh list consent.
- Protected cover rendering used authenticated same-origin fetches and loaded
  blob URLs under the deployed CSP, with no visitor third-party requests.

The rehearsal exposed and corrected the hub proxy's stale backend-DNS behavior
after container recreation. It now resolves the backend through a dynamic,
bounded Nginx upstream, matching the private deployment's existing pattern.

The synthetic services were stopped after validation; their test volumes were
retained. The existing community demo was not stopped or recreated.

If a private list has already been deleted and remote removal exhausts its
bounded retries, reconciliation remains available through the private status
and retry APIs. The removed list no longer has a dialog to reopen; this current
UI limitation and the exact endpoint are documented in the sharing contract.
The deletion confirmation warns that an old link can still work until remote
confirmation, and a regression verifies retry after private deletion.

## Browser checks

Checked actual Chromium CSS viewports at DPR 1:

| Surface | Desktop | Tablet | 200%-equivalent | Narrow |
| --- | --- | --- | --- | --- |
| Private sharing dialog | 1280×900 | 768×900 | 640×450 | 320×700 |
| Read-only shared list | 1280×900 | 768×900 | 640×450 | 320×700 |

Document `scrollWidth` matched `clientWidth` at each width. The private dialog
also had no internal horizontal overflow. The 640×450 viewport represents
reflow at 200% of a 1280×900 viewport; this was not a separate screen-reader
audit. Initial dialog focus, Escape closing and restoration to **Share list**
were checked in the real browser and covered by interaction tests. Layout
checks corrected checkbox-row specificity and compact missing-cover fallbacks.

## Migration and rollback

Private persistence moved from SQLite 8/JSON 13 to **SQLite 9/JSON 14**; the hub
moved from SQLite 1 to **2**. Old installations begin with sharing disabled.

Synthetic pre-upgrade databases were created with the old binaries. New
binaries upgraded and reopened them, preserving exact private backup content
apart from the version and preserving an existing hub profile/timestamp.
Matching old binaries then reopened separate pre-upgrade database copies with
identical API results. Failed-DDL unit tests verified transactional rollback.

## 7417 feedback update

Only source project `honne` was updated, still bound to `127.0.0.1:7417` and
using `honne_honne-data`. Before upgrade, retained both old image IDs/tags,
validated a portable backup, stopped the frontend/backend, and archived the
entire stopped volume with restrictive permissions.

Backups and image manifest are retained locally under
`.opencode/backups/list-sharing-20261204T164528Z/`. They contain private data and
must not be committed, uploaded or shared publicly.

Before upgrading the real database, offline store-only checks exercised
upgrade, restart and old-code rollback on **copies of that stopped backup**.
No workers or external requests were started for those owner-data rehearsals.
The upgraded backend was checked before reopening the feedback frontend.

After upgrade, the portable snapshot was identical except for its version:
**49 titles, one personal list and 53 Activity events** were preserved, together
with favorites, 3×3, appearance, preferences, IDs/counters and integration state.
The profile/favorites/3×3/preferences/list/public-profile API responses also
matched their pre-upgrade values. Sharing remains unavailable/disabled, with no
shared lists and no configured hub.

The personal release on **18473**, its Tailscale service, and the existing
community-demo containers retained their original container and image IDs.
Rollback requires matching retained code **and** the pre-upgrade volume copy;
never start an old binary against schema 9, edit schema numbers, or overwrite
owner edits made after the feedback frontend reopened.
