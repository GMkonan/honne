# Community hub MVP: public profiles without a separate login

## Status and delivery boundary

Confirmed direction:

- Owner clarification, 2026-11-12: one community website with individual public
  profiles, automatic updates, and browsing other people's published
  information.
- Owner decision, 2026-11-13: no separate community signup/login for the MVP.
- Owner approval: implement the reviewed MVP end to end and provide an isolated
  environment for testing.

This scope is implemented locally from source. See [community operations](../community.md)
for the two-Library demo, current API/deployment behavior, image policy,
recovery, moderation, and rollback. It does not authorize publishing existing
personal data, Internet hosting, a push, or a release. Publication writes remain
authenticated: each private Honne proves ownership of the profile it updates.

Related context: [#38](https://github.com/GMkonan/honne/issues/38),
[#46](https://github.com/GMkonan/honne/issues/46), and
[the current roadmap](roadmap.md#current-focus-2026-11-13). This plan reflects
the owner's clarification; neither GitHub issue is changed here.

## Product outcome

A person activates sharing from their own Honne, receives a stable public URL,
and has a visual profile that stays synchronized without manual exports. Anyone
can visit the shared website and explore its listed profiles without an account.
Private Honne remains the collection manager and remains usable without the hub.

```mermaid
flowchart LR
  H[Private Honne Settings and Library] -->|Profile-scoped authenticated publication| P[Community hub and its own database]
  P --> V[Public profiles, collections and discovery]
```

The hub does not crawl private instance URLs, receive private database access or
provider credentials, or expose management routes. Public visitors read stored
hub data; their visits do not cause private-instance or catalog API calls.

## Owner experience

1. Open a dedicated public-profile area in private Settings. Sharing starts off.
2. Choose an available public `@handle`, public display name, optional
   bio/avatar, publication scope, and optional personal fields. Preview the
   exact public data.
3. Explicitly activate publication. Honne creates/claims the hub profile and
   keeps its scoped publication credential in the backend. No email, password,
   OAuth login or separate website signup is required.
4. Save a separate recovery key offered during activation. It is sensitive and
   is not a public profile field or an ordinary portable Library backup.
5. Continue editing the Library normally. Changes covered by the approved policy
   are published automatically. Settings shows confirmed/pending/failed state
   and the last successful publication, not merely the last local edit.
6. Change the public identity/visibility or remove the profile from private
   Settings, using the stored credential. No separate public account area exists
   in this MVP.

A taken handle produces a clear conflict and does not attach to the other
person's profile. Handle ownership, stable internal profile identity and local
media IDs are different concepts. Creation must be safely retryable after a lost
response, without claiming duplicate profiles.

## Included in the implemented MVP

| Area                 | Complete behavior                                                                                                                                              |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public profile       | Stable URL such as `/u/handle`, public handle/name, optional bio and explicitly selected avatar, with the last confirmed publication time.                     |
| Public collection    | Titles and types, permitted cover images, title search, type/status filters and bounded pagination. Status and rating are included only if explicitly enabled. |
| Favorites            | Optional automatically updated favorites section, intersected with the shared collection. Hidden favorites do not leak through cards or counts.                |
| Discovery            | Public directory and search by handle/display name for listed profiles; visitors can open each person's profile and collection.                                |
| Private controls     | Preview, activate, edit the sharing policy, inspect publication status, retry a failed update, recover access and remove the profile.                          |
| Ownership and safety | Profile-scoped credentials, recovery, stale-update rejection, abuse limits, and an operator-controlled suspension/removal path.                                |

No fake follow/comment/feed buttons or other nonfunctional controls are part of
the delivered interface.

## Sharing scope and field defaults

Propose two understandable modes: share the whole collection, or share selected
Library entries. In whole-collection mode, the activation preview explicitly
explains that future entries will also be shared. In selected-entry mode, future
entries stay private until selected. Changing scope produces an updated preview
and requires confirmation before expanding disclosure.

Public title/type/approved cover are the basic entry information. Status, rating
and favorites are separate profile-level opt-ins. This MVP does not expose
progress, private notes, activity/history, integration accounts/jobs, secrets,
backups, internal errors, or private collection totals. New software fields stay
private unless deliberately added to the public contract.

Use a dedicated allowlisted public DTO, not a private Library object or backup
with fields subtracted. Public counts derive only from public entries. Stable
provider/type/ID identity may identify catalog media; manual records remain
profile-scoped and are never merged across people by title alone.

Public identity and avatar selection are explicit. Do not silently reuse the
private profile name or private uploads. Public favorites reflect the approved
sharing policy; private favorites or a
[3×3 PNG export](../development/overview-favorites.md) alone are never
activation consent.

## No login does not mean no authentication

The hub still stores a profile and its ownership credentials internally, but not
an email/password account or a public login session for this MVP. The backend
identifies the publication target from the verified credential, never from an
arbitrary owner/profile ID supplied in the payload.

Publication credentials are generated securely, profile-scoped, stored securely
in private Honne, revocable, and never placed in URLs, logs or public payloads.
The hub stores appropriate credential verifiers, not recoverable plaintext keys.
The implementation uses standard random bearer credentials and SHA-256
verifiers. Recovery consumes and rotates both credentials with generation-bound
idempotency receipts; unresolved tuples survive lost responses and paused
destination restores. No separate identity service or custom encryption is used.

A separate recovery key prevents installation loss from automatically losing
the profile. Recovery through a new/restored private Honne replaces both
credentials and the generation, invalidating old writes and consumed recovery
keys. A handle, instance URL, or matching display name is
not recovery proof. With neither a working credential nor a saved recovery key,
automatic recovery is not promised; an operator must not grant ownership based
on a claimed username alone.

There is no owner login to the public site while Honne is offline. Normal owner
controls require a working private instance and network access, or recovery via
a new one. The hub operator must still be able to suspend/remove a profile
through a protected administrative path independent of that instance. This is a
real tradeoff of the accepted no-login direction, not an invisible account
fallback.

## Automatic publication and offline behavior

Reuse the existing durable-outbox pattern, not AniList-specific jobs or tokens:

1. A change affecting permitted public data saves local state and pending
   publication work in one transaction. Local collection writes never wait on
   the public website. Changes only to excluded/private data do not leak their
   timing through public publication metadata.
2. A lifecycle-managed worker prepares a bounded, versioned full public snapshot
   and sends it over HTTPS. Coalesce superseded work and use bounded
   retry/backoff.
3. Bind work to the hub, profile, publisher generation and sharing-policy
   version. Network I/O happens outside the private store lock.
4. The hub validates authority, schema, content and revision, then atomically
   replaces the profile's public data and discovery information. Acknowledge
   only after durable acceptance. Duplicate sends are idempotent; stale sends
   cannot overwrite newer data or privacy changes.
5. Keep pending/failed states actionable and distinguish them from confirmed
   publication. A hub outage leaves local Honne usable. Invalid publication
   leaves the previous valid public version intact, with a clear failure
   locally.
6. While private Honne is offline, the last received public version stays
   visible. Reconnection reconciles and publishes current permitted state, not
   blind replay of stale snapshots. No instantaneous-update or latency guarantee
   is invented.

## Images and external data

The MVP is visual, not a text-only export. Public avatar and cover handling must
have explicit size/type/dimension limits, safe image processing, metadata
removal where applicable, rights/attribution review and a bounded storage
lifecycle. Propose serving approved public assets from hub-controlled storage,
prepared at publication time. Missing, failed or unpermitted images show a real
fallback; visitors must not trigger an arbitrary image proxy or catalog API
lookup.

Do not make the hub fetch arbitrary participant-supplied URLs or copy private
uploads without consent. API access is not blanket redistribution permission;
review included providers before public deployment, including
[TMDB](https://developer.themoviedb.org/docs/faq) and
[Open Library](https://openlibrary.org/developers/api). Image codecs, hosting or
other new dependencies still require explicit approval if implementation needs
packages not already approved.

## Removal, restore and compatibility

Pausing updates, revoking a key, and removing public data are different actions.
Removal hides the profile/entries from public reads and discovery and
invalidates the publisher generation so delayed jobs cannot recreate it.
Re-publication needs fresh explicit authorization. If removal cannot be
confirmed, show it as pending or failed; never claim that clearing local
settings deleted the remote profile.

Define removal of controlled assets/cache references and retention in hub
backups. Do not promise erasure of third-party screenshots, downloads or
archives.

Private publication settings, public mappings and outbox state require additive
store/backup migrations, atomic rollback and restart/restore coverage. Select
actual schema versions at implementation time. Ordinary portable backups exclude
credentials and recovery keys. Old backups default to sharing disabled; restored
publication state remains paused until current ownership, hub generation and
sharing consent are reconciled. Restore must not silently republish old data.

The hub has its own database and backup policy, preserving ownership and removal
state; its backups are not private Honne backups. Rollback uses matching backups
and images, not edited schema numbers. Disabling community participation must
leave the private collection intact.

## Outside this MVP

- Independent signup/login, email/password recovery, or managing the Library on
  the community website.
- Following, feeds, comments, reactions, messaging and notifications.
- Public reviews, private notes, progress/history, advanced comparative
  statistics, public banners and 3×3 publishing/export features.
- A shared catalog that automatically merges different provider identities,
  recommendation algorithms, or a federation protocol.
- arr and Weblate integration work, which remain separate product tracks.

These exclusions define this delivery, not permanent
rejection of the broader community/social direction.

## Hosting and admission

The implementation uses Go, React, hub-owned SQLite/assets, and separate Docker
Compose services. Existing approved dependencies are reused. The normal private
deployment remains independent when sharing is off.

Activation uses one-use expiring invitation codes in private Honne, bounded
requests/publication, and protected operator CLI moderation. No public login is
added. An open-activation policy or Internet host is a separate product/operating
decision, not an undocumented switch.

Before real publication, name the operator, public origin, permitted image/data
sources, backup/retention and emergency-takedown procedures. Local
implementation and synthetic rehearsal do not authorize exposure of owner data.

## Acceptance criteria

- Two independent private instances can activate different public handles and
  publish real selected data on the same hub without separate signup/login.
- Neither a duplicate handle nor another profile's payload ID can claim or
  modify someone else's profile. Recovery rotates ownership credentials without
  allowing old publishers or delayed jobs to regain access.
- An authorized collection/status/rating/favorite change appears after confirmed
  publication; private-only changes and newly added software fields never leak.
- Whole-collection and selected-entry modes handle future items as disclosed.
  Hidden titles/favorites cannot be inferred from public counts, search or
  assets.
- Visitors can navigate profiles, search listed people and public titles, filter
  collections, view permitted images and use bounded pagination anonymously.
- Pending sends survive restart; duplicate/stale deliveries, network failure,
  failed persistence, restore, visibility reduction and removal preserve
  truthful state and do not break local Library use or resurrect unpublished
  data.
- Public responses/assets contain no private sentinel fields, credentials or
  executable untrusted markup. Verify authorization, image/URL boundaries,
  limits, operator takedown and removal before exposure.
- Verify keyboard access, readable loading/empty/failure states, 320 px/tablet/
  desktop/200%-equivalent layouts and the repository's complete validation
  contract using synthetic instances/profiles. The [operations guide](../community.md)
  provides the reproducible isolated environment.

This document records the approved no-login scope. Implementation and synthetic
local validation do not constitute a commit, push, issue update, release, hosted
service, or migration of the owner's running installation.
