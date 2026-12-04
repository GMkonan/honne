# Personal lists

## Product direction

Personal lists are the first slice of a broader list experience. Collaboration,
selective sharing, and challenges may extend the same concept. The private-list
implementation below remains separate from public-profile data. The owner has
now selected [read-only unlisted sharing without a public profile](list-sharing.md)
as the next slice; its implementation and migration plan are separate from the
already delivered private-list UI.

The owner selected mixed-media lists containing only titles already in the
private Library. Lists are curated selections, not separate Libraries.

## Initial scope

- Create, rename, describe, and delete a personal list.
- Select existing Library titles visually and set their order manually.
- Mix media types in one list; the same title may belong to multiple lists.
- Keep each title's existing identity, rating, status, and progress. List edits
  must not duplicate titles, change consumption statistics, or enqueue AniList
  changes.
- Deleting a list removes only the list. Deleting a Library title removes its
  memberships in the same durable operation without deleting any list.
- Keep favorites and the independent 3×3 selection unchanged.
- Include lists and their order in portable backups and restores. Older backups
  restore with no personal lists; restore continues to replace rather than
  merge.

## Library integration

After comparing interactive HTML concepts, the owner selected D · Index, refined
its index and opened-list view, and explicitly approved implementing that design
in Honne. On 2026-12-04, the owner selected option 3, horizontal rows, for the
opened-list page after comparing new previews. D remains the private index.
These decisions supersede the earlier retractable selector and opened-list card
grid; they do not authorize public sharing or a new persistence model.

- Add Lists to Library section navigation, not the global topbar. Give its
  private index the stable `#lists` route. Search names and descriptions, show
  compact ordered cover compositions, descriptions, media formats, and counts,
  and provide All titles, New list, and failure-specific retry actions.
- Open lists on the existing `#library/list?list=<id>` routes with horizontal
  title rows: small covers, title/type/year, status, progress, rating, and an
  explicit Library-entry edit action. Keep the ordinary Library in its card grid.
  Keep title search, ordering, progress editing, and media details available.
  Media/status filters belong only to the ordinary Library; ignore them inside
  lists without changing their selection when returning to the Library.
  Preserve `#library/list` for the complete collection and
  canonicalize old `#lists/<id>` links without adding history or losing OAuth
  query feedback. `#lists` is now the index, not a full-collection alias.
- Use a dedicated opened-list heading with description, total membership, and
  editing actions, followed by the title rows and filtered count. Keep Lists
  active in section navigation and provide an explicit All lists return path.
  Hide the profile banner on the index and selected lists, but preserve it on
  the ordinary Library and other existing profile surfaces.
- Use saved list order by default, with normal collection sorting available as
  an alternative. Keep ordinary collection sorting separate from list sorting.
- Move focus to main on page navigation, scroll index/detail transitions to the
  page start, and preserve deep links, reload, browser back/forward, and return
  from media details to the originating list.
- Prioritize Add titles, keep Edit list secondary, and keep confirmed deletion
  separate. Add titles opens the existing editor with focus on candidate search.
  No separate cover-upload or media-playback flow is introduced.
- Provide creation, editing, removal, search within Library candidates, and
  keyboard-operable ordering, with explicit save and inline failure recovery.
- Open the confirmed saved list after creation/editing. Return to the index only
  after confirmed deletion, and explain that Library titles remain untouched.
- Keep loading, empty, failed, and successful states distinct. A failed refresh
  must not discard valid lists or an unsaved draft. Unavailable Library previews
  must not make a populated list appear empty. Never fall back to the entire
  collection when a selected list is missing or cannot be loaded.

## Earlier selector refinement (superseded)

The initial selector and its subsequent visual polish are historical iterations,
not the current product direction. The D implementation remains frontend-only:
API contracts, JSON 13, SQLite 8, memberships, and saved ordering are unchanged.
Preserve pre-existing uncommitted feature/community work and keep this
delivery's diff identifiable. Browser/screen-reader validation remains distinct
from automated interaction coverage.

## Deferred

- Automatic/filter-driven lists and personal tags.
- Adding catalog titles that are absent from the Library.
- Comments or reviews per list entry, discussions, and notifications.
- Invitations, shared editing, voting, and group watch state.
- Image export and publishing lists in community discovery. Unlisted read-only
  links have moved to the separately scoped [next slice](list-sharing.md).
- Goals, deadlines, bingo, badges, and other challenge rules.

List names, descriptions, memberships, and ordering remain private. Any future
publication needs a separate explicit policy and allowlisted public contract;
enabling a public profile must not implicitly publish personal lists.

## Approved persistence plan

When the first list slice was planned, the working tree already contained
uncommitted community work using JSON version 12 and SQLite schema 7. Do not
revert, overwrite, stage, or commit that work as part of personal lists. The
owner approved continuing on this working tree with the compatibility and
rollback plan below. Review the combined behavior while keeping the
list-specific changes identifiable.

The implementation uses JSON version 13 and SQLite schema 8, with list state
owned by the existing store:

- Add local monotonic list IDs, list metadata, ordered Library memberships, and
  a durable next-list-ID counter.
- Add dedicated SQLite list and membership tables, constrained to existing
  Library titles, without cascade deletes. Preserve all existing identifiers,
  records, queues, preferences, and community state during upgrade.
- Upgrade existing stores to empty personal lists. Continue accepting supported
  old JSON backups; validate new list IDs, counters, duplicates, memberships,
  field sizes, and ordering before replacing any state.
- Include list state in snapshot cloning and rollback. Failed mutations,
  deletion cleanup, or restore must leave both memory and durable state intact.
- Use bounded same-origin private API endpoints and the existing authentication
  boundary. Do not add dependencies or a second store.

Use isolated copies for migration development and destructive checks. The owner
subsequently approved the existing sample-data source instance on port 7417 as
the default UI-feedback target, with its reviewed backup/upgrade procedure in
`docs/development.md`. Before a database upgrade, retain a verified full
pre-upgrade stopped-volume backup. Data rollback restores that backup with its
matching old build; starting an old backend against the upgraded store is not a
rollback, and old builds cannot preserve newly created lists. The later Library
selector integration is frontend-only and requires no schema or backup-format
change.

## Acceptance and validation

- Exercise create, update, ordered membership, and deletion through HTTP and
  verify state after reopening JSON and SQLite stores.
- Cover invalid input, missing titles, duplicate memberships, monotonic IDs,
  concurrent access, and rollback after write failure.
- Cover old-store migration, old/new backup restore, title-deletion cleanup,
  unchanged favorites/3×3, and unchanged community publication content.
- Cover frontend loading, empty/error/retry states, cancellation, stale
  responses, confirmed saves, preserved drafts, keyboard actions, and focus.
- Run the full workspace validation contract and review the list-specific diff.
- Validate responsive layouts at 320 px, tablet, desktop, and 200% zoom, or
  explicitly report any manual checks not performed.

Implementation, local commits, and remote publication are separate stages.
Feedback updates on 7417 do not authorize updating the personal 18473 release,
publishing data, pushing commits, or delivering a release.

## Earlier delivery history

The working-tree implementation includes the private `/api/lists` CRUD API,
Library-scoped selection on the existing card grid, visual editing,
keyboard-operable ordering, and confirmed deletion. The former standalone Lists
page and its tab were removed; editor and deletion dialogs were retained. Backup
previews display personal-list counts and explicitly warn that restore replaces
current lists too. JSON 13 and SQLite schema 8 remain unchanged.

The complete workspace contract passed: formatting, Go vet, frontend lint and
typecheck, both Go race suites, 280 private-frontend tests, 10 hub-frontend
tests, both frontend builds, and all three Compose configurations. Coverage
includes failed writes, old/new backup restore, schema-7 upgrade and rollback,
unchanged favorites/3×3, and no publication changes from private-list edits.
Added regressions cover local rather than global controls, shared-grid
filtering, manual/normal sorting, legacy/deep routes, back navigation,
non-jumping list selection, selector search/dismissal, focus restoration, failed
drafts and stale responses. Missing or failed selected lists never silently show
all titles.

The updated frontend was deployed to the owner's 7417 source instance after a
portable backup and retention of the old frontend image. The served JavaScript
and CSS were checked against the running image. All 49 titles and 53 activities
were unchanged; the backend, database deployment, 18473, and Tailscale were not
restarted or replaced. No sample list was inserted automatically.

Earlier isolated checks of the initial standalone page/editor used synthetic
data and missing-cover fallbacks at CSS viewports 320×760, 768×900, 1280×900,
and 640×450 (200%-equivalent), device pixel ratio 1. They are historical checks,
not visual validation of the new inline selector. Current browser tooling
returns `context canceled`; actual desktop/mobile/200%-equivalent layout and
screen-reader checks of the integrated panel remain pending. Interaction and
keyboard behavior passed automated tests. No complete WCAG audit is claimed.

Collaboration, public sharing, challenges, production migration, commits, push,
and release are not part of this delivery.

### Visual refinement validation and feedback

The visual refinement passed the complete workspace validation contract:
formatting, Go vet, frontend lint/typecheck, both Go race suites, 289 private
frontend tests, 10 hub frontend tests, both builds, all three Compose
configurations, and whitespace checks. The focused list suites passed 49 tests.
Added coverage checks named triggers, complete accessible long names, keyboard
list switching, Escape/focus restoration, filtered/total counts, singular/empty
membership, and an unavailable selection not masquerading as All titles.

Only the source frontend on 7417 was rebuilt and recreated, after retaining its
previous image and validating a portable backup. Served HTML, JavaScript, and
CSS match both the running image and the validated build. The complete portable
snapshot is unchanged: 49 titles, 53 activities, and the owner's one existing
list. No example list was created. The backend container and image are
unchanged; 18473, Tailscale, migrations, and publication settings were not
changed. Frontend rollback uses the retained image without restoring or
downgrading data.

For owner feedback, open Library, switch between the existing list and All
titles, apply filters to compare visible and total membership, and check Add
titles, Edit list, and return navigation. The panel browser remains unavailable
with `context canceled`; actual 320 px/tablet/desktop/200%-equivalent layout and
screen-reader checks remain pending. Automated interaction tests do not
establish visual or full WCAG conformance. No commit or remote delivery was
performed, because the affected files include pre-existing uncommitted feature
work.

## Earlier delivery: D index implementation

The approved D direction is implemented in the real frontend, not just the HTML
playground. Lists has its own private index at `#lists`, with name/description
search, compact ordered cover compositions, formats, counts, explicit
empty/error states, and retained rows after failed refreshes. Opened lists keep
their existing `#library/list?list=<id>` URLs, use a dedicated heading and
grouped editing actions, and return to the index after confirmed deletion. The
original media grid, manual/alternate sorting, Library editing, and return from
media details remain available. Ordinary Library keeps its profile banner and
existing route.

The obsolete selector component, its selector-only stylesheet, and selector
tests were removed. Their relevant controller/dialog regressions were migrated
to the index/detail tests. Dialogs remain shared; mobile list filters now use a
native disclosure with explicit expanded/hidden state and focus restoration when
a viewport change collapses focused controls. No backend, schema, API,
dependency manifest, synchronization, or publication behavior changed.

Validation passed: formatting, Go vet, frontend lint and strict typecheck, both
Go race suites, 295 private-frontend tests, 10 hub-frontend tests, both frontend
builds, all three Compose configurations, and whitespace checks. The focused
list component/navigation/API suites passed 55 tests, including confirmed saves,
failed drafts, repeated-submit prevention, delayed acknowledgements after
navigation, stale loads, keyboard navigation, modal focus, responsive
disclosure, and preservation of membership versus filtered counts.

The source frontend on 7417 was rebuilt and recreated only after retaining the
previous frontend image and downloading and validating a restricted-permission
portable backup. Served HTML, JavaScript, and CSS match the running image and
validated build. The complete portable snapshot is identical before and after:
49 titles, 53 activities, and the owner's one existing list. The list API
matches the saved snapshot; no sample list was inserted. Backend
container/image, 18473, Tailscale, and publication settings were not changed.
Rollback uses the retained frontend image only, without restoring or downgrading
data.

Visual validation remains limited: the side-panel browser was unavailable, and
an isolated Chromium attempt could not start because `libglib-2.0.so.0` is
missing. No system packages or application dependencies were installed to bypass
this limitation. Actual 320 px/tablet/desktop/200%-equivalent layout, overflow,
and screen-reader checks remain pending; automated DOM/keyboard checks are not a
visual or complete WCAG audit.

No commit, push, or release was performed. The working tree contains
pre-existing feature/community work; an isolated before/after diff and
deployment verification were retained locally instead of mixing that work into a
commit.

## Earlier delivery: horizontal opened-list rows (option 3)

The owner selected the horizontal-list preview on 2026-12-04. Opened lists now
use compact rows with small covers, type/title/year, status, progress, rating,
and a named Library-entry edit button. The existing D index and ordinary Library
card grid are unchanged. The list heading stays compact, without a new banner.

Rows retain saved membership order, alternate sorting, combined filters, title
search, details/return navigation, and the existing management dialog. Progress
uses episodes, pages or chapters as appropriate; games retain playtime/replays,
and movies show viewing state, available runtime, and rewatches. Unknown totals,
missing covers/years and absent ratings have explicit fallbacks. Planned revisits
and synchronization feedback remain visible. No API, schema, migration,
dependency, synchronization, or publication policy changed.

Validation passed: format, lint, strict typecheck, Go vet and both race suites,
26 Python release tests, 22 Node release tests, a zero-finding dependency audit,
311 private-frontend tests, 10 hub-frontend tests, both builds, and source,
release, demo and production hub Compose validation. The three focused row/list
component and application suites passed 50 tests, including row keyboard
actions, type-aware progress, unknown totals, details/return routing, tracking
editor opening, and preserving the normal Library grid.

The panel browser checked the actual React implementation at 1440×960,
768×1024, 720×480, and 320×900 CSS pixels (DPR 1), including cover containment,
page overflow, search, sorting, mobile filters, filtered versus total membership,
long names/descriptions, and opening/cancelling the tracking editor with Escape
and restored focus. The 720×480 layout is 200%-equivalent, not an actual zoom
test. No screen-reader audit or complete WCAG certification is claimed.

Only the source frontend on 7417 was rebuilt and recreated, after retaining its
previous image and saving a mode-0600 portable backup validated by the backup
preview endpoint. Served HTML, JavaScript and CSS exactly match the validated
build and running image. The complete portable snapshot is unchanged: 49
titles, 53 activities, and one existing list. No example data or personal edits
were saved. The source backend, personal release on 18473, Tailscale, and
community containers are unchanged. Frontend rollback uses the retained image
without restoring or downgrading data.

Owner visual feedback remains the next product check. No commit, push or release
was performed; pre-existing feature/community work is preserved and the
incremental diff, validation, backup and deployment evidence remain local.

## Current delivery: equal width and simplified controls

The owner's follow-up removes the index's nested 1040 px cap: both the list
index and opened list now fill the shared page container, up to 1220 px, with
identical responsive gutters. Opened lists retain title search and the List
order/sort selector, without Filters or Clear filters. The ordinary Library's
media/status filters remain available and retain their selection on return,
but never silently hide members inside a list. Empty-search guidance now refers
to searching, not to a removed filter control.

The obsolete list-filter disclosure component, its styles and disclosure-only
tests were removed. Application regressions cover the absence of filter
controls, search/empty recovery, ordering, Library-filter isolation and return,
and empty lists with an active Library filter. The focused suites passed 50
tests; all 311 private-frontend tests, 10 hub tests and the remaining validation
contract passed. Two legacy tests initially reached the unchanged 5-second
timeout; the complete frontend suite passed with two workers, without changing
timeouts, assertions or the test configuration.

The running 7417 frontend was checked at 1440×960, 768×1024, 720×480 and 320×900
CSS pixels (DPR 1). Both pages have equal content widths and left edges at each
size (1220, 728, 680 and 292 px respectively), with no page overflow and only
the sort selector beside/below the retained search. The 720×480 viewport is
200%-equivalent; actual browser zoom and screen-reader testing are not claimed.

Only the source frontend was updated after validating a mode-0600 portable
backup and retaining its previous image for rollback. Served assets match the
validated build and container. The complete portable snapshot remains unchanged
at 49 titles, 53 activities and one list; the backend, personal release on
18473, Tailscale and community containers are unchanged. No commit, push or
release was performed. Incremental diff, validation and deployment evidence are
retained locally.
