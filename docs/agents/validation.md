# Validation contract

Run validation from the repository root.

```yaml
format: test -z "$(gofmt -l backend/*.go hub/backend/*.go)" && (cd frontend && deno fmt --check src/ vite.config.ts vitest.config.ts) && (cd hub/frontend && deno fmt --check src/ vite.config.ts vitest.config.ts) && deno fmt --check .github/release/package.json .github/release/*.mjs .github/release/test/*.mjs
lint: (cd backend && go vet ./...) && (cd hub/backend && go vet ./...) && (cd frontend && deno task lint) && (cd hub/frontend && deno task lint) && deno lint .github/release/*.mjs .github/release/test/*.mjs
typecheck: (cd frontend && deno task typecheck) && (cd hub/frontend && deno task typecheck)
audit: npm --prefix .github/release audit
test: python3 -B -m unittest discover -s .github/scripts -p 'test_*.py' && npm --prefix .github/release run check && (cd backend && go test -race ./...) && (cd hub/backend && go test -race ./...) && (cd frontend && deno task test) && (cd hub/frontend && deno task test)
build: (cd frontend && deno task build) && (cd hub/frontend && deno task build)
compose: docker compose config --quiet && docker compose --env-file hub/demo.env -p honne-community-demo -f hub/compose.yaml -f hub/demo.compose.yaml config --quiet && docker compose --env-file hub/.env.example -p honne-community -f hub/compose.yaml config --quiet
guidelines:
  - AGENTS.md
  - GUIDELINES.md
  - backend/GUIDELINES.md
  - frontend/GUIDELINES.md
```

## Execution notes

Use Node 26.14.0 (the CI pin; compatible Node 26 >=26.13 is required) for
release-tooling commands. This does not change the Go/Deno application runtime.
Install the release-only tooling with `npm --prefix .github/release ci
--ignore-scripts --no-audit --no-fund` before its tests. Keep Node/npm out of
the application runtime. Release tests use disposable local bare repositories
and a recording `gh` stub, never GitHub/registry publication. They deliberately
use `--test-isolation=none` and sequential execution: semantic-release's stdout
capture otherwise interferes with Node's worker test-reporting protocol. Check
the final test counts, not just whether a reporter printed some successes.
Run the full `npm audit` without omission/severity filters; findings fail CI
before planning/publication even while the publisher is disabled. The local
tooling `.npmrc` only handles legacy plugin peer metadata; it does not turn off
auditing. Keep that compatibility setting out of global or application config.

Run full workspace and staged-snapshot frontend suites sequentially, not at the
same time. Each suite already uses parallel workers; concurrent suites can exhaust
host resources and cause existing 5-second tests to time out. When that happens,
rerun without a competing suite before diagnosing an application regression.
Do not raise timeouts or weaken assertions to conceal resource contention.

Do not use `set -e` as the only failure propagation inside a validation group that
is itself followed by `||`: Bash can ignore errexit throughout that group. Run
the group as an unconditionally executed command under `set -e`, or connect every
required check with `&&`. Confirm individual test/build outcomes before claiming
that validation passed.

Do not use a bare `! command` as an assertion under `set -e`: Bash exempts
negated commands from errexit. Use an explicit `if ...; then ...; exit 1; fi`
when a matching check must stop validation or release publication.

For browser overflow checks, compare `document.documentElement.scrollWidth`
against `document.documentElement.clientWidth`, not `window.innerWidth`:
classic scrollbars consume layout space. Record the actual CSS viewport and
device pixel ratio, not just the requested emulation size. Verify 320 px,
tablet, desktop, and a 200%-equivalent viewport on both community surfaces.
Use one automation handle per actual browser target so emulation state does
not race between named handles.
