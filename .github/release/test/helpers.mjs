import { execFileSync } from "node:child_process";
import { Writable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { runRelease } from "../engine.mjs";

export const root = fileURLToPath(new URL("../../../", import.meta.url));

export function fixture(t, baseVersion = "1.0.0") {
  const fixtures = join(root, ".opencode", "branch-releases", "fixtures");
  mkdirSync(fixtures, { recursive: true });
  const directory = mkdtempSync(join(fixtures, "repo-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const cwd = join(directory, "source");
  const remote = join(directory, "remote.git");
  mkdirSync(cwd);
  const git = (...args) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git("init", "--initial-branch=release");
  for (
    const [key, value] of [
      ["user.name", "Release fixture"],
      ["user.email", "release@example.invalid"],
      ["commit.gpgSign", "false"],
      ["tag.gpgSign", "false"],
      ["core.hooksPath", join(directory, "no-hooks")],
    ]
  ) git("config", key, value);
  let revision = 0;
  function commit(message) {
    writeFileSync(
      join(cwd, "README.md"),
      `Synthetic fixture revision ${++revision}\n`,
    );
    git("add", "README.md");
    git("commit", "-m", message);
  }
  commit("chore: synthetic stable base");
  git("tag", `v${baseVersion}`);
  git("branch", "main");
  git("branch", "dev");
  git("clone", "--bare", cwd, remote);
  git("remote", "add", "origin", remote);
  git("fetch", "origin");
  git("switch", "dev");

  function context(dryRun = true, expectedTag) {
    const name = git("branch", "--show-current");
    const env = {
      ...process.env,
      CI: "true",
      GITHUB_ACTIONS: "true",
      GITHUB_EVENT_NAME: "push",
      HONNE_PRERELEASES_ENABLED: "true",
      GITHUB_REPOSITORY: "GMkonan/honne",
      GITHUB_REF: `refs/heads/${name}`,
      GITHUB_REF_NAME: name,
      GITHUB_SHA: git("rev-parse", "HEAD"),
      GITHUB_WORKSPACE: cwd,
    };
    for (
      const key of [
        "GH_TOKEN",
        "GITHUB_TOKEN",
        "GITHUB_HEAD_REF",
        "GITHUB_BASE_REF",
        "GITHUB_OUTPUT",
        "EXPECTED_TAG",
      ]
    ) {
      delete env[key];
    }
    if (expectedTag) env.EXPECTED_TAG = expectedTag;
    return { cwd, env, branch: { name }, options: { dryRun } };
  }

  async function calculate(overrides = {}, contextOverride) {
    const output = new Writable({
      write(_chunk, _encoding, done) {
        done();
      },
    });
    return await runRelease({
      repositoryUrl: pathToFileURL(remote).href,
      dryRun: true,
      ...overrides,
    }, { ...context(), ...contextOverride, stdout: output, stderr: output });
  }

  function recordRelease(tag, channel) {
    git("tag", tag);
    git(
      "notes",
      "--ref",
      "semantic-release",
      "add",
      "-m",
      JSON.stringify({ channels: [channel] }),
      tag,
    );
    // Every push in these tests targets this disposable file-system bare repository.
    git(
      "push",
      "origin",
      `HEAD:refs/heads/${git("branch", "--show-current")}`,
      `refs/tags/${tag}`,
      "refs/notes/semantic-release",
    );
  }

  function assets(tag) {
    mkdirSync(join(cwd, ".github", "scripts"), { recursive: true });
    mkdirSync(join(cwd, "deploy"));
    copyFileSync(
      join(root, ".github/scripts/release.py"),
      join(cwd, ".github/scripts/release.py"),
    );
    for (const name of ["compose.yaml", ".env.example"]) {
      copyFileSync(join(root, "deploy", name), join(cwd, "deploy", name));
    }
    execFileSync(
      "python3",
      ["-B", ".github/scripts/release.py", "assets", tag],
      { cwd },
    );
  }

  function recordingGh() {
    const bin = join(directory, "bin");
    const log = join(directory, "gh.jsonl");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "gh"),
      `#!${process.execPath}\n` +
        "const fs = require('node:fs');\n" +
        "fs.appendFileSync(process.env.COMMAND_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');\n" +
        "process.exit(Number(process.env.GH_EXIT_CODE || 0));\n",
      { mode: 0o700 },
    );
    return {
      env: { PATH: `${bin}:${process.env.PATH}`, COMMAND_LOG: log },
      commands: () => {
        try {
          return readFileSync(log, "utf8").trim().split("\n").filter(Boolean)
            .map(JSON.parse);
        } catch (error) {
          if (error.code === "ENOENT") return [];
          throw error;
        }
      },
    };
  }

  return {
    cwd,
    remote,
    git,
    commit,
    context,
    calculate,
    recordRelease,
    assets,
    recordingGh,
  };
}
