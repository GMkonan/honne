import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import config from "../release.config.mjs";

const tooling = fileURLToPath(new URL("../", import.meta.url));
const readJSON = (path) => JSON.parse(readFileSync(path, "utf8"));
const manifest = readJSON(join(tooling, "package.json"));
const lock = readJSON(join(tooling, "package-lock.json"));
const forbidden = new Set([
  "semantic-release",
  "npm",
  "@semantic-release/npm",
  "@semantic-release/github",
]);

function installedNames(directory) {
  if (!existsSync(directory)) return [];
  const packages = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .flatMap((entry) => {
      const path = join(directory, entry.name);
      return entry.name.startsWith("@")
        ? readdirSync(path).map((name) => join(path, name))
        : [path];
    });
  return packages.flatMap((path) => [
    readJSON(join(path, "package.json")).name,
    ...installedNames(join(path, "node_modules")),
  ]);
}

test("the exact approved core and plugin versions are installed on Node 26", () => {
  const [major, minor] = process.versions.node.split(".").map(Number);
  assert.equal(major, 26);
  assert.ok(minor >= 13);
  assert.equal(manifest.devDependencies["@semantic-release/core"], "1.0.0");
  assert.equal(manifest.private, true);
  assert.equal(manifest.overrides, undefined);
  for (const [name, version] of Object.entries(manifest.devDependencies)) {
    assert.match(version, /^\d+\.\d+\.\d+$/);
    assert.equal(
      readJSON(join(tooling, "node_modules", name, "package.json")).version,
      version,
    );
    assert.equal(lock.packages[""].devDependencies[name], version);
  }
});

test("the unused monolithic engine and bundled publishers are absent from lockfile and disk", () => {
  for (const [path, entry] of Object.entries(lock.packages)) {
    assert.notEqual(entry.inBundle, true, path);
    for (const name of forbidden) {
      assert.ok(
        path !== `node_modules/${name}` &&
          !path.endsWith(`/node_modules/${name}`),
        path,
      );
    }
  }
  for (const name of installedNames(join(tooling, "node_modules"))) {
    assert.equal(forbidden.has(name), false, name);
  }
});

test("legacy peer compatibility is local and does not disable or filter auditing", () => {
  const settings = readFileSync(join(tooling, ".npmrc"), "utf8").split("\n")
    .map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
  assert.deepEqual(settings, ["legacy-peer-deps=true"]);
  const actual = execFileSync("npm", [
    "--prefix",
    tooling,
    "config",
    "get",
    "legacy-peer-deps",
  ], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  assert.equal(actual, "true");
});

test("the engine keeps an explicit analyzer, notes generator and guarded publisher only", () => {
  assert.equal(config.plugins.length, 3);
  assert.match(config.plugins[0][0], /@semantic-release\/commit-analyzer\//);
  assert.match(
    config.plugins[1][0],
    /@semantic-release\/release-notes-generator\//,
  );
  assert.equal(
    config.plugins[2],
    fileURLToPath(new URL("../plugin.mjs", import.meta.url)),
  );
});
