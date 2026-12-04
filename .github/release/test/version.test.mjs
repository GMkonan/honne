import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "./helpers.mjs";

test("dev calculates an alpha with real semantic-release without publishing a tag", async (t) => {
  const repo = fixture(t);
  repo.commit("feat: add a synthetic feature");
  const before = repo.git("--git-dir", repo.remote, "tag", "--list");
  const result = await repo.calculate();
  assert.equal(result.nextRelease.gitTag, "v1.1.0-alpha.1");
  assert.equal(result.nextRelease.channel, "alpha");
  assert.match(result.nextRelease.notes, /synthetic feature/);
  assert.equal(repo.git("--git-dir", repo.remote, "tag", "--list"), before);
});

test("the next alpha increments the existing channel counter", async (t) => {
  const repo = fixture(t);
  repo.commit("feat: first feature");
  repo.recordRelease("v1.1.0-alpha.1", "alpha");
  repo.commit("fix: repair that feature");
  assert.equal((await repo.calculate()).nextRelease.gitTag, "v1.1.0-alpha.2");
});

test("merging dev into main starts a beta without replacing the alpha", async (t) => {
  const repo = fixture(t);
  repo.commit("feat: first feature");
  repo.recordRelease("v1.1.0-alpha.1", "alpha");
  repo.git("switch", "main");
  repo.git(
    "merge",
    "--no-ff",
    "dev",
    "-m",
    "Merge pull request #1 from owner/dev\n\nchore(release): beta 1.1.0",
  );
  const result = await repo.calculate();
  assert.equal(result.nextRelease.gitTag, "v1.1.0-beta.1");
  assert.equal(result.nextRelease.channel, "beta");
  assert.match(
    repo.git("--git-dir", repo.remote, "tag", "--list"),
    /v1\.1\.0-alpha\.1/,
  );
});

test("the next beta increments its own counter", async (t) => {
  const repo = fixture(t);
  repo.git("switch", "main");
  repo.commit("fix: first repair");
  repo.recordRelease("v1.0.1-beta.1", "beta");
  repo.commit("perf: make that repair faster");
  assert.equal((await repo.calculate()).nextRelease.gitTag, "v1.0.1-beta.2");
});

test("a manual stable tag and synchronized release branch start the next alpha cycle", async (t) => {
  const repo = fixture(t);
  repo.git("switch", "main");
  repo.commit("feat: the approved stable scope");
  repo.recordRelease("v1.1.0-beta.1", "beta");
  repo.git("tag", "v1.1.0");
  repo.git("branch", "-f", "release", "main");
  repo.git("push", "origin", "release", "refs/tags/v1.1.0");
  repo.git("switch", "dev");
  repo.git("merge", "--ff-only", "main");
  repo.commit("fix: the next experimental change");
  assert.equal((await repo.calculate()).nextRelease.gitTag, "v1.1.1-alpha.1");
});

test("documentation and maintenance-only pushes do not produce a version", async (t) => {
  const repo = fixture(t);
  for (const type of ["docs", "chore", "test", "ci", "refactor"]) {
    repo.commit(`${type}: synthetic maintenance`);
  }
  assert.equal(await repo.calculate(), false);
});

test("breaking changes preserve semantic-release's major-version rules", async (t) => {
  const repo = fixture(t, "0.5.0");
  repo.commit(
    "feat!: replace the synthetic contract\n\nBREAKING CHANGE: previous fixture is incompatible",
  );
  assert.equal((await repo.calculate()).nextRelease.gitTag, "v1.0.0-alpha.1");
});

test("GitHub merge commit titles are understood without squashing the release history", async (t) => {
  const repo = fixture(t);
  repo.git("switch", "main");
  repo.commit(
    "Merge pull request #2 from owner/feature\n\nfeat: merged feature title",
  );
  const result = await repo.calculate();
  assert.equal(result.nextRelease.gitTag, "v1.1.0-beta.1");
  assert.match(result.nextRelease.notes, /merged feature title/);
});

test("missing stable reference fails closed instead of making main stable", async (t) => {
  const repo = fixture(t);
  repo.git("branch", "-D", "release");
  repo.git("--git-dir", repo.remote, "symbolic-ref", "HEAD", "refs/heads/main");
  repo.git("--git-dir", repo.remote, "update-ref", "-d", "refs/heads/release");
  assert.equal(
    repo.git("--git-dir", repo.remote, "rev-parse", "--verify", "HEAD"),
    repo.git("rev-parse", "main"),
  );
  repo.commit("feat: a feature without a stable reference");
  await assert.rejects(
    repo.calculate(),
    (error) => error.errors?.some((entry) => entry.code === "ERELEASEBRANCHES"),
  );
});
