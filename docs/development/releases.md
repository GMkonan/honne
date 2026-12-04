# Stable releases and automatic alpha/beta prereleases

The owner approved a model inspired by Feur-Inc/1loop: `dev` publishes alphas,
`main` publishes betas, and `release` is the stable reference branch. Node 26
and `@semantic-release/core` are release-only tooling, not app dependencies.
Preparing these workflows does not authorize GitHub branch creation, a push,
registry/release publication, or an installation update. Each delivery action
still requires current explicit owner approval. An approved push to `dev` or
`main` can now publish a prerelease automatically once the operator enables it.

## Version contract

| Source | Tag | Publication |
| --- | --- | --- |
| Push to `dev` | `vX.Y.Z-alpha.N` | Automatic GitHub Pre-release, never Latest |
| Push to `main` | `vX.Y.Z-beta.N` | Automatic GitHub Pre-release, never Latest |
| Approved tag, reachable from `main` and `release` | `vX.Y.Z` | Explicit stable release, existing Latest behavior |
| Legacy manual tag, reachable from `main` | `vX.Y.Z-canary.N` | Explicit Pre-release, never Latest |

Numbers have no leading zeroes; `N` starts at 1. semantic-release calculates
alpha/beta base versions and counters from committed history, Git tags, and
channel notes. Do not edit a VERSION file or hand-number these channels.
`v0.6.0-alpha.1` and `v0.6.0-beta.1` are examples, not published versions.
Bare channel tags, zero counters, RC suffixes, and build metadata are rejected.
The earlier manual canary format remains supported, not generated automatically.

Choose a new, unused tag for each publication. Do not move tags, overwrite
published assets, force-push, or reuse a version number. Both services and the
downloaded Compose use the same exact full version tag. There are no moving
`alpha`, `beta`, `canary`, `edge`, or Docker `latest` aliases: the two-image pair
must not be switched independently through mutable channel pointers. The
registry's tag immutability policy is not changed by this implementation.

## Commit history and merges

Use Conventional Commits in English. `feat` requests a minor version;
`fix`/`perf` request a patch. Breaking changes request a major version, including
`0.x` → `1.0.0`. Ordinary `docs`, `chore`, `ci`, `test`, or `refactor` changes
alone do not publish a release; a breaking-change marker still overrides the
ordinary type. Checks run even when no version is due.

Prefer coherent feature branches into `dev`, squashed with a Conventional
Commit title. Promote `dev` into `main` with a merge commit, not a squash, so
the beta retains feature commits and channel history. GitHub merge commit
titles are parsed explicitly. This change does not install remote rulesets,
branch protection, PR-title checks, or PR/merge automation.

## Publication boundary

The branch workflow runs only for pushes to `dev`/`main`, never PRs, forks,
schedules, or manual dispatch. It requires a full dependency audit without
omission/severity filters, then validates Python/Node release tooling, the private
backend/frontend, and their Compose configurations. If the checkout includes
the optional `hub` module, its backend, frontend and Compose checks also run;
an incomplete module fails rather than being silently skipped. Frontend suites
run sequentially. This keeps release tooling independent of uncommitted hub work.
Only then does a semantic-release dry run select a version. No-release pushes skip
registry login, image publication, tags, and release creation. Publishing is
disabled unless the repository Actions variable `HONNE_PRERELEASES_ENABLED`
is explicitly `true`; validation still runs while it is unset/false. Both live
and planning entrypoints enforce that activation independently of the workflow.

The selected version renders `compose.yaml`/`env.example`, validated with real
Compose before building either image. Both image builds must succeed before
the final semantic-release invocation. That invocation checks the channel,
original workflow SHA, expected version, and exact asset bytes again before
creating/pushing a tag. Version drift fails closed. Images retain amd64/arm64,
revision/version labels, provenance, and SBOMs.

The custom publisher uses `gh --verify-tag --prerelease --latest=false`, a
backup warning and generated notes. No npm package is published; the default
npm/GitHub publication plugins are not configured. Stable and legacy-canary
tags retain the manual publisher; alpha/beta tags are excluded/rejected there
to avoid a second publisher. Stable source validation also requires ancestry
on `origin/release`. Stable `gh release create` arguments and installation
defaults are unchanged.

Both workflows share a concurrency group without cancelling running publishers.
This prevents overlap, but is not a FIFO or guaranteed per-push queue. Failure
can leave an already-built image or a pushed semantic-release tag without a
completed GitHub release. Inspect both image tags, source SHA, Git tag and
release state before retrying. Do not delete/rewrite published versions to make
a rerun appear fresh. No retention cleanup removes old prereleases.

Only committed source is delivered. Preserve unrelated working-tree changes
and review the intended revision before delivery. There is no deployment job,
polling updater, personal-instance restart or data migration. Publication is
not permission to install.

### Local preparation without publication

Run from the repository root:

Use the CI Node 26.14.0 runtime for npm/Node commands. The modular core needs
Node 26 >=26.13; do not run it with the previous Node 24 installation.

```bash
python3 -B .github/scripts/release.py classify v0.6.0-canary.1
python3 -B .github/scripts/release.py classify v0.6.0-alpha.1
python3 -B -m unittest discover -s .github/scripts -p 'test_*.py' -v
npm --prefix .github/release ci --ignore-scripts --no-audit --no-fund
npm --prefix .github/release run check
npm --prefix .github/release audit
```

Dependency installation and audit contact npm but do not publish. Tests never
contact GitHub/GHCR: Python runs actual workflow shell blocks with recording
stubs, and Node uses real semantic-release with disposable local bare
repositories and a recording `gh`. Local fixture refs/tags are created and
pushed only between directories under the workspace, then removed. The real
application repository's branches/tags are untouched. Coverage includes
alpha/beta counters, no-release pushes, beta promotion, stable-cycle reset,
source/channel guards, version drift, asset tampering and publication failure.

Node suites run sequentially with isolation disabled because semantic-release's
stdout capture otherwise corrupts Node's worker reporting protocol. Passing
tests is not a clean audit: also require `npm audit` to pass. See the
[dependency composition](../../.github/release/README.md) for why the unused
monolithic publishers were removed and legacy peer compatibility is scoped.

The `assets` subcommand renders `release/compose.yaml` and `release/env.example`
from the checked-in `deploy` templates in its current working directory. It
fails on invalid tags/templates or an existing output directory rather than
overwriting prior output. It never builds or publishes images, creates a tag,
calls GitHub, or changes a running installation. `verify-assets` compares
existing artifacts with the selected version/templates without overwriting.
Validate generated Compose assets with `docker compose ... config --quiet`;
do not run `up` as part of
release preparation. The complete local validation contract is in
[the validation guide](../agents/validation.md).

## Future activation, only after explicit approval

Preparation does not create local or remote `dev`/`release` branches. Before
activating either workflow:

1. Review the release-only dependency tree and require a clean full npm audit.
   Do not hide findings with omission/severity filters or continue-on-error.
2. Choose a verified already-published stable tag as baseline. Create remote
   `release` at that commit, not at the dirty working tree or an unapproved
   experimental tip. semantic-release requires this stable reference and fails
   closed without it.
3. Commit/deliver only coherent reviewed changes containing the workflow,
   tooling/lockfile and documentation. Preserve pre-existing feature work.
4. Create/update `dev` from the approved source and decide remote protection.
   An authorized push to `dev`/`main` may publish automatically: inspect all
   unreleased Conventional Commits, not only the newest commit.
5. Only after the dependency review and delivery approval, set the repository
   Actions variable `HONNE_PRERELEASES_ENABLED=true`. It is left unset by this
   preparation. To pause publication later, set it false/unset and let any
   already-running publisher finish; do not interrupt a tag/image transaction.
6. Verify the first alpha and beta, both exact image versions/assets, Pre-release
   status and absence of Latest. Updating 7417/18473 is a separate decision.

### Explicit stable delivery

Review the selected scope and backup/rollback plan. After authorization,
advance `release` to the approved stable commit already on remote `main`, using
a normal reviewed fast-forward/merge, never a force-push. Then create/push only
the new approved `vX.Y.Z` tag at that commit. The tag workflow verifies ancestry
on both remote branches. Pushing `release` alone publishes nothing. Synchronize
`dev` with the resulting stable history before the next cycle. Do not rename
or edit a beta into a stable release.

The earlier canary tag flow remains available when explicitly selected:

```bash
# Illustrative values. Replace with the explicitly approved version and commit.
VERSION=v0.6.0-canary.1
COMMIT=APPROVED_MAIN_COMMIT
python3 -B .github/scripts/release.py classify "$VERSION" &&
git fetch --no-tags origin main &&
git merge-base --is-ancestor "$COMMIT" origin/main &&
git tag -a "$VERSION" "$COMMIT" -m "Honne $VERSION" &&
git push origin "refs/tags/$VERSION"
```

Push only the approved tag, not `--tags`. That push authorizes the manual workflow to
publish images and a GitHub pre-release. It does not update any installation.
Afterward, verify the Pre-release badge, absence of Latest, both image versions,
and the exact-tag Compose assets before considering a personal update.

## Stable scope is a separate decision

Testing a feature in a canary is not approval to ship it in a stable release.
Keep features in coherent commits/branches, choose the approved stable scope,
and validate the final combined source again. Publish a new `vX.Y.Z` tag when
that source is ready. Do not edit a canary release into a stable release or
assume removing its suffix changes which code it contains. Alpha/beta
automation does not approve the whole experimental branch for a stable release.

## Installation compatibility and recovery

Experimental versions are selected explicitly by their full version tag.
Download assets from `/releases/download/<exact-tag>/`, not `/releases/latest/`.
The stable installation instructions remain unchanged. A downloaded release
Compose embeds the version: changing `HONNE_VERSION` in an existing `.env`
does not switch that Compose to an experimental version.

There is no new application code, database migration, storage location, origin,
authentication setting, or port change in this workflow update. Neither the
feedback instance on 7417 nor the personal instance on 18473 is updated by
preparing or publishing a canary. Preserve each installation's own Compose,
private `.env`, exact image IDs/tags, volume name, port, and OAuth settings when
an update is separately approved. Never share a writable volume between the
two instances.

A later canary may include schema migrations. Before installing it, review
compatibility, validate a portable backup, preserve the previous images and
configuration, and take a stopped-volume backup when required. Rehearse
migrations on a copy, not the personal collection. Follow
[the upgrade and recovery instructions](../self-hosting.md#update-and-roll-back).

Going from a canary to an older stable version is a downgrade, not inherently a
safe promotion. An older backend may reject the newer schema or backup format.
Do not start it against upgraded data. Preserve the current volume and a fresh
export before restoring matching pre-update data; that recovery point does not
include later edits. Never discard newer writes or alter schema/version fields
to manufacture compatibility.

If the workflow itself needs to be rolled back, revert its change through a
normal reviewed commit. Do not move published tags, delete releases/packages,
restore data, or deploy older images as an automatic CI recovery step.
