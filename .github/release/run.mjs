import { appendFileSync } from "node:fs";
import { runRelease } from "./engine.mjs";
import { channels, verifyConditions } from "./plugin.mjs";

const phase = process.argv[2];
if (!["plan", "publish"].includes(phase)) {
  throw new Error("Usage: node .github/release/run.mjs plan|publish");
}

const dryRun = phase === "plan";
if (dryRun && !process.env.GITHUB_OUTPUT) {
  throw new Error("Planning requires GITHUB_OUTPUT");
}
verifyConditions({}, {
  cwd: process.cwd(),
  env: process.env,
  branch: { name: process.env.GITHUB_REF_NAME },
  options: { dryRun },
});

const result = await runRelease({ dryRun });
if (!result && !dryRun) {
  throw new Error(
    "The planned release no longer exists; no release was published",
  );
}
if (dryRun) {
  const output = result
    ? `release=true\ntag=${result.nextRelease.gitTag}\nchannel=${
      channels[process.env.GITHUB_REF_NAME]
    }\n`
    : "release=false\n";
  appendFileSync(process.env.GITHUB_OUTPUT, output);
}
