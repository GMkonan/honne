import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export const channels = Object.freeze({ dev: "alpha", main: "beta" });

function execute(command, args, context) {
  return execFileSync(command, args, {
    cwd: context.cwd,
    env: context.env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export function verifyConditions(_config, context) {
  const { env, branch, options } = context;
  if (
    env.HONNE_PRERELEASES_ENABLED !== "true" || env.GITHUB_ACTIONS !== "true" ||
    env.GITHUB_EVENT_NAME !== "push" ||
    env.GITHUB_REPOSITORY !== "GMkonan/honne" ||
    !Object.hasOwn(channels, branch.name) ||
    env.GITHUB_REF_NAME !== branch.name ||
    env.GITHUB_REF !== `refs/heads/${branch.name}`
  ) {
    throw new Error(
      "Prereleases require explicit activation and a dev/main push in the Honne workflow",
    );
  }
  if (
    !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA || "") ||
    execute("git", ["rev-parse", "HEAD"], context) !== env.GITHUB_SHA
  ) {
    throw new Error(
      "The checked-out commit does not match the approved workflow source",
    );
  }
  if (!options.dryRun && !env.EXPECTED_TAG) {
    throw new Error(
      "Publication requires the version selected before the image builds",
    );
  }
}

export function verifyRelease(config, context) {
  verifyConditions(config, context);
  const { nextRelease, branch, env, options } = context;
  const channel = channels[branch.name];
  const number = "(?:0|[1-9][0-9]*)";
  const pattern = new RegExp(
    `^v${number}\\.${number}\\.${number}-${channel}\\.[1-9][0-9]*$`,
  );
  if (
    !pattern.test(nextRelease.gitTag) ||
    nextRelease.gitTag !== `v${nextRelease.version}` ||
    nextRelease.channel !== channel
  ) {
    throw new Error(
      "The calculated version does not match the branch's prerelease channel",
    );
  }
  if (!options.dryRun) {
    if (nextRelease.gitTag !== env.EXPECTED_TAG) {
      throw new Error(
        "The calculated version changed after the image builds; publication stopped",
      );
    }
    execute("python3", [
      "-B",
      ".github/scripts/release.py",
      "verify-assets",
      env.EXPECTED_TAG,
    ], context);
  }
}

export function publish(config, context) {
  if (context.options.dryRun) {
    throw new Error("Dry runs cannot invoke the publisher");
  }
  verifyRelease(config, context);
  const { nextRelease, cwd } = context;
  const notes = join(cwd, "release", "notes.md");
  writeFileSync(
    notes,
    "Experimental prerelease; not a stable release. Back up your data and review " +
      "the upgrade and rollback instructions before installing.\n\n" +
      (nextRelease.notes || ""),
  );
  execute("gh", [
    "release",
    "create",
    nextRelease.gitTag,
    "release/compose.yaml",
    "release/env.example",
    "--verify-tag",
    "--prerelease",
    "--latest=false",
    "--title",
    `Honne ${nextRelease.gitTag}`,
    "--notes-file",
    notes,
  ], context);
  return {
    name: "GitHub prerelease",
    url: `https://github.com/GMkonan/honne/releases/tag/${nextRelease.gitTag}`,
  };
}
