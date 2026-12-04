import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { publish, verifyConditions, verifyRelease } from "../plugin.mjs";
import { fixture } from "./helpers.mjs";

function releaseContext(repo, dryRun = false, tag = "v1.1.0-alpha.1") {
  return {
    ...repo.context(dryRun, tag),
    nextRelease: {
      gitTag: tag,
      version: tag.slice(1),
      channel: "alpha",
      notes: "Synthetic notes",
    },
  };
}

test("local, pull-request, tag, fork and stable-branch invocations are rejected", (t) => {
  const repo = fixture(t);
  for (
    const override of [
      { HONNE_PRERELEASES_ENABLED: "false" },
      { GITHUB_ACTIONS: "false" },
      { GITHUB_EVENT_NAME: "pull_request" },
      { GITHUB_REF: "refs/tags/v1.1.0-alpha.1" },
      { GITHUB_REPOSITORY: "someone/honne" },
      { GITHUB_SHA: "0".repeat(40) },
      { GITHUB_REF_NAME: "another" },
    ]
  ) {
    const context = releaseContext(repo);
    context.env = { ...context.env, ...override };
    assert.throws(() => verifyConditions({}, context));
  }
  const context = releaseContext(repo);
  context.branch = { name: "release" };
  context.env.GITHUB_REF = "refs/heads/release";
  assert.throws(() => verifyConditions({}, context));
  context.branch = { name: "constructor" };
  context.env.GITHUB_REF_NAME = "constructor";
  context.env.GITHUB_REF = "refs/heads/constructor";
  assert.throws(() => verifyConditions({}, context));
});

test("the live phase requires a planned version and rejects channel or version drift", (t) => {
  const repo = fixture(t);
  const missing = releaseContext(repo);
  delete missing.env.EXPECTED_TAG;
  assert.throws(
    () => verifyConditions({}, missing),
    /requires the version selected/,
  );
  for (
    const nextRelease of [
      { gitTag: "v1.1.0", version: "1.1.0", channel: "alpha" },
      { gitTag: "v1.1.0-beta.1", version: "1.1.0-beta.1", channel: "beta" },
      {
        gitTag: "v1.1.0-alpha.01",
        version: "1.1.0-alpha.01",
        channel: "alpha",
      },
      { gitTag: "v1.1.0-alpha.1", version: "1.1.0-alpha.2", channel: "alpha" },
      { gitTag: "v1.1.0-alpha.2", version: "1.1.0-alpha.2", channel: "alpha" },
    ]
  ) {
    const context = releaseContext(repo);
    context.nextRelease = nextRelease;
    assert.throws(() => verifyRelease({}, context));
  }
});

test("publication uses only the pinned assets, prerelease and never-latest flags", (t) => {
  const repo = fixture(t);
  const tag = "v1.1.0-alpha.1";
  repo.assets(tag);
  const gh = repo.recordingGh();
  const context = releaseContext(repo);
  Object.assign(context.env, gh.env);
  context.nextRelease.notes =
    "A note with $(touch should-not-run), quotes and a newline\nSecond line";
  const result = publish({}, context);
  const notes = join(repo.cwd, "release", "notes.md");
  assert.deepEqual(gh.commands(), [[
    "release",
    "create",
    tag,
    "release/compose.yaml",
    "release/env.example",
    "--verify-tag",
    "--prerelease",
    "--latest=false",
    "--title",
    `Honne ${tag}`,
    "--notes-file",
    notes,
  ]]);
  assert.match(readFileSync(notes, "utf8"), /Back up your data/);
  assert.match(readFileSync(notes, "utf8"), /\$\(touch should-not-run\)/);
  assert.equal(
    result.url,
    `https://github.com/GMkonan/honne/releases/tag/${tag}`,
  );
});

test("missing or modified assets stop before gh is invoked", (t) => {
  const repo = fixture(t);
  const gh = repo.recordingGh();
  const context = releaseContext(repo);
  Object.assign(context.env, gh.env);
  assert.throws(() => publish({}, context));
  repo.assets(context.nextRelease.gitTag);
  const file = join(repo.cwd, "release", "compose.yaml");
  writeFileSync(
    file,
    readFileSync(file, "utf8").replace(
      "honne-backend:v1.1.0-alpha.1",
      "honne-backend:v9.9.9",
    ),
  );
  assert.throws(() => publish({}, context));
  assert.deepEqual(gh.commands(), []);
});

test("main publishes a beta with the same never-latest boundary", (t) => {
  const repo = fixture(t);
  repo.git("switch", "main");
  const tag = "v1.1.0-beta.1";
  repo.assets(tag);
  const gh = repo.recordingGh();
  const context = releaseContext(repo, false, tag);
  context.nextRelease.channel = "beta";
  Object.assign(context.env, gh.env);
  publish({}, context);
  assert.equal(gh.commands()[0][2], tag);
  assert.ok(gh.commands()[0].includes("--prerelease"));
  assert.ok(gh.commands()[0].includes("--latest=false"));
});

test("a gh failure is not reported as a successful publication", (t) => {
  const repo = fixture(t);
  repo.assets("v1.1.0-alpha.1");
  const gh = repo.recordingGh();
  const context = releaseContext(repo);
  Object.assign(context.env, gh.env, { GH_EXIT_CODE: "1" });
  assert.throws(() => publish({}, context));
  assert.equal(gh.commands().length, 1);
});

test("a direct dry-run publication attempt never invokes gh", (t) => {
  const repo = fixture(t);
  const gh = repo.recordingGh();
  const context = releaseContext(repo, true);
  Object.assign(context.env, gh.env);
  assert.throws(() => publish({}, context), /Dry runs cannot invoke/);
  assert.deepEqual(gh.commands(), []);
});

test("a real semantic-release run stops version drift before creating a remote tag", async (t) => {
  const repo = fixture(t);
  repo.commit("feat: a tested change");
  const before = repo.git("--git-dir", repo.remote, "tag", "--list");
  const context = repo.context(false, "v1.1.0-alpha.99");
  await assert.rejects(
    repo.calculate({ dryRun: false }, context),
    /calculated version changed/,
  );
  assert.equal(repo.git("--git-dir", repo.remote, "tag", "--list"), before);
});

test("a full publication uses only a disposable local remote and a recording gh stub", async (t) => {
  const repo = fixture(t);
  repo.commit("feat: a tested change");
  repo.assets("v1.1.0-alpha.1");
  const gh = repo.recordingGh();
  const context = repo.context(false, "v1.1.0-alpha.1");
  Object.assign(context.env, gh.env);
  const result = await repo.calculate({ dryRun: false }, context);
  assert.equal(result.nextRelease.gitTag, "v1.1.0-alpha.1");
  assert.match(
    repo.git("--git-dir", repo.remote, "tag", "--list"),
    /v1\.1\.0-alpha\.1/,
  );
  assert.equal(gh.commands().length, 1);
});
