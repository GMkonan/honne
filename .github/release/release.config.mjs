import { fileURLToPath } from "node:url";

const parserOpts = {
  mergePattern: "^Merge pull request #(\\d+) from (.*)$",
  mergeCorrespondence: ["id", "source"],
};

export default {
  repositoryUrl: "https://github.com/GMkonan/honne.git",
  tagFormat: "v${version}",
  branches: [
    "release",
    { name: "main", prerelease: "beta", channel: "beta" },
    { name: "dev", prerelease: "alpha", channel: "alpha" },
  ],
  plugins: [
    [fileURLToPath(import.meta.resolve("@semantic-release/commit-analyzer")), {
      preset: "conventionalcommits",
      parserOpts,
    }],
    [
      fileURLToPath(
        import.meta.resolve("@semantic-release/release-notes-generator"),
      ),
      {
        preset: "conventionalcommits",
        parserOpts,
      },
    ],
    fileURLToPath(new URL("./plugin.mjs", import.meta.url)),
  ],
};
