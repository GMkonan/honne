# Release-only tooling

The owner approved the official modular `@semantic-release/core` engine for CI
version calculation and alpha/beta publication. Application builds and runtime
remain Go/Deno; this private npm package is not published or copied into either
application image.

## Pinned compatibility

- CI uses Node 26.14.0. Core 1.0.0 requires Node 26 >=26.13; Node 24 is no longer
  supported for these release-only commands.
- Direct dependencies are exact versions, with the transitive tree committed in
  `package-lock.json`. Use `npm ci --ignore-scripts`, not an unreviewed update.
- The Conventional Commits preset is 9.3.1: the configured notes generator uses
  changelog writer 8. Preset 10 requires writer 9 and fails real release tests.
- Only the commit analyzer, notes generator and local guarded publisher are
  configured. There is no npm-package publisher, changelog commit, version-file
  commit, automatic branch merge, or default GitHub issue/comment automation.
- `engine.mjs` composes the official core API with the explicit plugin stack;
  production and the local fixture tests use that same integration.

## Scoped peer compatibility

The existing analyzer/notes plugins still declare the monolithic
`semantic-release` package as a peer. Their programmatic API is supplied by core,
but npm would otherwise reinstall that wrapper and its unused publishers.
The owner approved `legacy-peer-deps=true` in this package's `.npmrc` only.
It does not change global npm configuration, application dependencies, audit
settings, or the release permissions. Keep it local and ship it with the lockfile.
The real-core integration tests verify plugin compatibility; dependency tests
verify the exact direct versions and absence of the monolithic publisher chain.

## Dependency audit boundary

The original monolithic dependency tree reported 23 alerts, including high
severity findings through its bundled npm CLI. Scoped overrides did not replace
the vulnerable bundled files. The fix removes `semantic-release`, `npm`,
`@semantic-release/npm`, and `@semantic-release/github` from both the lockfile
and the actual installation instead of suppressing their reports. No overrides,
package patches, postinstall cleanup, or vulnerability allowlist are used.

Require `npm --prefix .github/release audit` to pass without omission/severity
filters. CI runs it before release planning and registry login, including when
publication is disabled. Zero findings are a point-in-time result for this package's
dependency tree, not a guarantee about global tools or the whole operating system.
Passing functional tests alone is never an audit substitute.

The repository Actions variable `HONNE_PRERELEASES_ENABLED` still must explicitly
be `true` to plan/publish. It is not changed by dependency remediation. Checks
run while publishing is disabled; activation is a separate authorized action.

## Local validation

From the repository root:

```sh
npm --prefix .github/release ci --ignore-scripts --no-audit --no-fund
npm --prefix .github/release audit
npm --prefix .github/release run check
python3 -B -m unittest discover -s .github/scripts -p 'test_*.py'
```

Tests exercise real semantic-release against disposable local bare repositories
and record `gh` calls. No real GitHub/registry operation is part of validation.
The live runner additionally requires an exact Honne GitHub Actions push,
matching checkout SHA/channel, a preselected version and matching asset bytes.

A tooling rollback must restore the manifest/lockfile, core integration,
package-local npm config and CI Node pin together from a reviewed revision.
Keep publication disabled and rerun the audit; do not restore an old vulnerable
tree merely to make a test pass. No application/data rollback is needed.

See [the release contract](../../docs/development/releases.md) for branch setup,
commit/merge policy, manual stable delivery, failure recovery and data safety.
