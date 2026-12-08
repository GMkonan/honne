import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from release import VERSION_MARKER, release_channel, render_assets


ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / ".github/workflows/release.yml"
PRERELEASE_WORKFLOW = ROOT / ".github/workflows/prerelease.yml"
WARNING = (
    "Experimental canary build; not a stable release. Back up your data and "
    "review the upgrade and rollback instructions before installing."
)


def workflow_script(name: str, workflow=WORKFLOW) -> str:
    block = workflow.read_text().split(f"      - name: {name}\n", 1)[1]
    lines = block.split("\n      - name:", 1)[0].splitlines()
    start = lines.index("        run: |") + 1
    script = []
    for line in lines[start:]:
        if line.strip() and not line.startswith("          "):
            break
        script.append(line[10:])
    return "\n".join(script)


class ReleaseTagTests(unittest.TestCase):
    def test_stable_tags_keep_their_classification(self):
        for tag in ("v0.0.0", "v0.6.0", "v12.34.56"):
            with self.subTest(tag=tag):
                self.assertEqual(release_channel(tag), "stable")

    def test_numbered_canaries_are_experimental(self):
        for tag in ("v0.0.0-canary.1", "v0.6.0-canary.2", "v12.34.56-canary.25"):
            with self.subTest(tag=tag):
                self.assertEqual(release_channel(tag), "canary")

    def test_numbered_branch_prereleases_have_distinct_channels(self):
        for channel in ("alpha", "beta"):
            for number in (1, 2, 100):
                with self.subTest(channel=channel, number=number):
                    self.assertEqual(release_channel(f"v0.6.0-{channel}.{number}"), channel)

    def test_other_formats_and_untrusted_suffixes_are_rejected(self):
        for tag in (
            "", "0.6.0", "v01.2.3", "v1.02.3", "v1.2.03", "v1.2", "v1.2.3.4",
            "v1.2.3-canary", "v1.2.3-canary.0", "v1.2.3-canary.01",
            "v1.2.3-canary.-1", "v1.2.3-canary.1.2", "v1.2.3-CANARY.1",
            "v1.2.3-beta.0", "v1.2.3-alpha.01", "v1.2.3-alpha", "v1.2.3-beta.1.2",
            "v1.2.3-rc.1", "v1.2.3+build.1", "v1.2.3-canary.1+sha",
            "refs/tags/v1.2.3", "v1.2.3 ", "v1.2.3\n", "v1.2.3-canary.1\nchannel=stable",
            "v1.2.3;echo unsafe", "../v1.2.3", "--prerelease", "v１.2.3",
        ):
            with self.subTest(tag=tag):
                with self.assertRaises(ValueError):
                    release_channel(tag)


class ReleaseAssetTests(unittest.TestCase):
    def setUp(self):
        self.compose = (ROOT / "deploy/compose.yaml").read_text()
        self.environment = (ROOT / "deploy/.env.example").read_text()

    def test_both_channels_pin_the_pair_without_changing_other_configuration(self):
        for tag in ("v0.6.0", "v0.6.0-canary.7", "v0.6.0-alpha.1", "v0.6.0-beta.2"):
            with self.subTest(tag=tag):
                compose, environment = render_assets(tag, self.compose, self.environment)
                self.assertEqual(compose, self.compose.replace(VERSION_MARKER, tag))
                for service in ("backend", "frontend"):
                    self.assertEqual(compose.count(f"ghcr.io/gmkonan/honne-{service}:{tag}\n"), 1)
                self.assertNotIn("HONNE_VERSION", compose)
                self.assertNotIn("HONNE_VERSION", environment)
                expected_lines = [
                    line for line in self.environment.splitlines()
                    if not line.startswith("HONNE_VERSION=")
                    and line != "# Keep backend and frontend on the same immutable release tag."
                ]
                self.assertEqual(environment, "\n".join(expected_lines).lstrip() + "\n")

    def test_malformed_templates_fail_before_assets_are_published(self):
        for compose in (
            self.compose.replace(VERSION_MARKER, "unexpected"),
            self.compose.replace(VERSION_MARKER, "unexpected", 1),
            self.compose + VERSION_MARKER,
            self.compose.replace("honne-backend:", "other-backend:"),
            self.compose.replace("honne-frontend:", "other-frontend:"),
            self.compose.replace(VERSION_MARKER, VERSION_MARKER + "-other"),
        ):
            with self.subTest(compose=compose):
                with self.assertRaises(ValueError):
                    render_assets("v0.6.0-canary.1", compose, self.environment)

    def test_invalid_versions_cannot_be_rendered(self):
        with self.assertRaises(ValueError):
            render_assets("../../unsafe", self.compose, self.environment)


class ReleaseWorkflowTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix=".release-test-", dir=ROOT)
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        scripts = self.root / ".github/scripts"
        scripts.mkdir(parents=True)
        shutil.copyfile(ROOT / ".github/scripts/release.py", scripts / "release.py")
        self.root.joinpath("deploy").mkdir()
        for name in ("compose.yaml", ".env.example"):
            shutil.copyfile(ROOT / "deploy" / name, self.root / "deploy" / name)
        self.bin = self.root / "bin"
        self.bin.mkdir()
        self.log = self.root / "commands.jsonl"
        self.output = self.root / "github-output"
        self.bin.joinpath("python3").symlink_to(sys.executable)
        stub = (
            f"#!{sys.executable}\n"
            "import json, os, sys\n"
            "from pathlib import Path\n"
            "command = Path(sys.argv[0]).name\n"
            "with open(os.environ['COMMAND_LOG'], 'a') as output:\n"
            "    output.write(json.dumps([command, *sys.argv[1:]]) + '\\n')\n"
            "if command == 'git' and sys.argv[1:3] == ['merge-base', '--is-ancestor']:\n"
            "    if sys.argv[-1] == 'origin/release':\n"
            "        sys.exit(int(os.environ['RELEASE_MERGE_EXIT']))\n"
            "    sys.exit(int(os.environ['MERGE_BASE_EXIT']))\n"
            "if command == 'npm':\n"
            "    sys.exit(int(os.environ['NPM_AUDIT_EXIT']))\n"
        )
        for name in ("git", "gh", "docker", "npm", "gofmt", "go", "deno"):
            executable = self.bin / name
            executable.write_text(stub)
            executable.chmod(0o700)

    def run_step(self, name, version="v0.6.0", channel="stable", merge_exit=0,
                 release_exit=0, workflow=WORKFLOW, audit_exit=0):
        self.log.write_text("")
        self.output.write_text("")
        return subprocess.run(
            ["bash", "-e", "-u", "-o", "pipefail", "-c", workflow_script(name, workflow)],
            cwd=self.root,
            env={
                "PATH": f"{self.bin}{os.pathsep}{os.environ.get('PATH', '')}",
                "HOME": str(self.root),
                "GITHUB_REF_NAME": version,
                "GITHUB_SHA": "test-commit",
                "GITHUB_OUTPUT": str(self.output),
                "RELEASE_CHANNEL": channel,
                "RELEASE_TAG": version,
                "COMMAND_LOG": str(self.log),
                "MERGE_BASE_EXIT": str(merge_exit),
                "RELEASE_MERGE_EXIT": str(release_exit),
                "NPM_AUDIT_EXIT": str(audit_exit),
            },
            capture_output=True, text=True,
        )

    def commands(self):
        return [json.loads(line) for line in self.log.read_text().splitlines()]

    def seed_assets(self):
        output = self.root / "release"
        output.mkdir()
        for name in ("compose.yaml", "env.example"):
            (output / name).write_text("test artifact\n")

    def test_classification_reaches_the_workflow_output_and_checks_main(self):
        for tag, channel in (("v0.6.0", "stable"), ("v0.6.0-canary.1", "canary")):
            with self.subTest(tag=tag):
                result = self.run_step("Validate release tag and source branch", tag, channel)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(self.output.read_text(), f"channel={channel}\n")
                commands = [
                    ["git", "fetch", "--no-tags", "origin", "main"],
                    ["git", "merge-base", "--is-ancestor", "test-commit", "origin/main"],
                ]
                if channel == "stable":
                    commands += [
                        ["git", "fetch", "--no-tags", "origin", "release"],
                        ["git", "merge-base", "--is-ancestor", "test-commit", "origin/release"],
                    ]
                self.assertEqual(self.commands(), commands)

    def test_invalid_tag_and_non_main_source_stop_validation(self):
        result = self.run_step("Validate release tag and source branch", "v0.6.0-beta.1")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.output.read_text(), "")
        self.assertEqual(self.commands(), [])
        result = self.run_step("Validate release tag and source branch", merge_exit=1)
        self.assertNotEqual(result.returncode, 0)

    def test_stable_source_must_also_be_on_the_release_reference(self):
        result = self.run_step("Validate release tag and source branch", release_exit=1)
        self.assertNotEqual(result.returncode, 0)

    def test_alpha_and_beta_tags_cannot_enter_the_manual_publisher(self):
        for tag in ("v0.6.0-alpha.1", "v0.6.0-beta.1"):
            with self.subTest(tag=tag):
                result = self.run_step("Validate release tag and source branch", tag)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(self.commands(), [])
                self.assertEqual(self.output.read_text(), "")

    def test_canary_publication_sets_prerelease_and_never_latest(self):
        self.seed_assets()
        tag = "v0.6.0-canary.1"
        result = self.run_step("Publish GitHub release", tag, "canary")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.commands(), [[
            "gh", "release", "create", tag, "release/compose.yaml", "release/env.example",
            "--verify-tag", "--generate-notes", "--title", f"Honne {tag}",
            "--prerelease", "--latest=false", "--notes", WARNING,
        ]])

    def test_stable_publication_keeps_the_original_command(self):
        self.seed_assets()
        result = self.run_step("Publish GitHub release")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.commands(), [[
            "gh", "release", "create", "v0.6.0", "release/compose.yaml", "release/env.example",
            "--verify-tag", "--generate-notes", "--title", "Honne v0.6.0",
        ]])

    def test_invalid_or_mismatched_channel_cannot_invoke_gh(self):
        for tag, channel in (
            ("v0.6.0-canary.1", "stable"), ("v0.6.0", "canary"),
            ("v0.6.0", "unknown"), ("v0.6.0-canary.0", "canary"),
            ("v0.6.0;echo unsafe", "stable"),
            ("v0.6.0-alpha.1", "alpha"), ("v0.6.0-beta.1", "beta"),
        ):
            with self.subTest(tag=tag, channel=channel):
                result = self.run_step("Publish GitHub release", tag, channel)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(self.commands(), [])

    def test_asset_step_generates_and_validates_the_selected_canary(self):
        tag = "v0.6.0-canary.2"
        result = self.run_step("Create release assets", tag)
        self.assertEqual(result.returncode, 0, result.stderr)
        expected = render_assets(
            tag, (ROOT / "deploy/compose.yaml").read_text(),
            (ROOT / "deploy/.env.example").read_text(),
        )
        for name, content in zip(("compose.yaml", "env.example"), expected):
            self.assertEqual((self.root / "release" / name).read_text(), content)
        self.assertEqual(self.commands(), [[
            "docker", "compose", "--env-file", "release/env.example", "-f",
            "release/compose.yaml", "config", "--quiet",
        ]])

    def test_asset_step_does_not_overwrite_an_existing_output(self):
        self.seed_assets()
        result = self.run_step("Create release assets", "v0.6.0-canary.1")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.commands(), [])
        self.assertEqual((self.root / "release/compose.yaml").read_text(), "test artifact\n")

    def test_invalid_template_stops_before_compose_or_publication(self):
        (self.root / "deploy/compose.yaml").write_text("invalid template")
        result = self.run_step("Create release assets", "v0.6.0-canary.1")
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((self.root / "release").exists())
        self.assertEqual(self.commands(), [])

    def test_unresolved_version_stops_the_asset_step_before_compose(self):
        template = self.root / "deploy/compose.yaml"
        template.write_text(template.read_text() + "\n# Unexpected ${HONNE_VERSION}\n")
        result = self.run_step("Create release assets", "v0.6.0-canary.1")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Unresolved release version in Compose", result.stderr)
        self.assertEqual(self.commands(), [])

    def test_branch_assets_are_validated_before_compose(self):
        for tag in ("v0.6.0-alpha.1", "v0.6.0-beta.2"):
            with self.subTest(tag=tag):
                if (self.root / "release").exists():
                    shutil.rmtree(self.root / "release")
                result = self.run_step("Create version-pinned prerelease assets", tag,
                                       workflow=PRERELEASE_WORKFLOW)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(self.commands(), [[
                    "docker", "compose", "--env-file", "release/env.example", "-f",
                    "release/compose.yaml", "config", "--quiet",
                ]])

    def test_verify_assets_rejects_modified_compose_or_environment(self):
        tag = "v0.6.0-alpha.1"
        result = self.run_step("Create version-pinned prerelease assets", tag,
                               workflow=PRERELEASE_WORKFLOW)
        self.assertEqual(result.returncode, 0, result.stderr)
        command = [sys.executable, "-B", ".github/scripts/release.py", "verify-assets", tag]
        self.assertEqual(subprocess.run(command, cwd=self.root, capture_output=True).returncode, 0)
        for name in ("compose.yaml", "env.example"):
            with self.subTest(name=name):
                path = self.root / "release" / name
                original = path.read_text()
                path.write_text(original + "\n# Modified after planning\n")
                result = subprocess.run(command, cwd=self.root, capture_output=True, text=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("does not match", result.stderr)
                path.write_text(original)

    def test_workflow_remains_tag_only_and_waits_for_validation_and_both_images(self):
        workflow = WORKFLOW.read_text()
        self.assertIn('on:\n  push:\n    tags:\n      - "v*.*.*"', workflow)
        self.assertIn('      - "!v*.*.*-alpha.*"', workflow)
        self.assertIn('      - "!v*.*.*-beta.*"', workflow)
        self.assertNotIn("workflow_dispatch:", workflow)
        self.assertIn("  publish-images:\n    needs: validate", workflow)
        self.assertIn("  publish-release:\n    needs: [validate, publish-images]", workflow)
        self.assertIn("channel: ${{ steps.release.outputs.channel }}", workflow)
        self.assertIn("RELEASE_CHANNEL: ${{ needs.validate.outputs.channel }}", workflow)
        self.assertIn("tags: ghcr.io/gmkonan/honne-${{ matrix.name }}:${{ github.ref_name }}", workflow)
        self.assertIn("platforms: linux/amd64,linux/arm64", workflow)
        self.assertIn("deno task check", workflow)
        self.assertIn("go test -race ./...", workflow)
        self.assertIn("python3 -B -m unittest discover -s .github/scripts", workflow)

    def test_branch_publisher_is_serialized_gated_and_never_deploys_or_deletes(self):
        workflow = PRERELEASE_WORKFLOW.read_text()
        self.assertIn("branches: [dev, main]", workflow)
        self.assertNotIn("workflow_dispatch:", workflow)
        self.assertNotIn("pull_request:", workflow)
        self.assertIn("fetch-depth: 0", workflow)
        self.assertIn("persist-credentials: false", workflow)
        self.assertIn("if: vars.HONNE_PRERELEASES_ENABLED == 'true'", workflow)
        self.assertIn("HONNE_PRERELEASES_ENABLED: ${{ vars.HONNE_PRERELEASES_ENABLED }}", workflow)
        for content in (workflow, WORKFLOW.read_text()):
            self.assertIn("group: honne-publication", content)
            self.assertIn("cancel-in-progress: false", content)
        names = [
            "Validate release tooling", "Validate backend and hub",
            "Validate frontend and hub sequentially", "Validate Compose files",
            "Plan the prerelease without publication", "Create version-pinned prerelease assets",
            "Build and publish the pinned backend", "Build and publish the pinned frontend",
            "Publish the same version after both images succeeded",
        ]
        positions = [workflow.index(f"- name: {name}\n") for name in names]
        self.assertEqual(positions, sorted(positions))
        for name in names[5:]:
            block = workflow.split(f"- name: {name}\n", 1)[1].split("      - name:", 1)[0]
            self.assertIn("if: steps.plan.outputs.release == 'true'", block)
        for service in ("backend", "frontend"):
            self.assertIn(f"tags: ghcr.io/gmkonan/honne-{service}:${{{{ steps.plan.outputs.tag }}}}", workflow)
        self.assertIn("EXPECTED_TAG: ${{ steps.plan.outputs.tag }}", workflow)
        for forbidden in ("compose up", "compose down", "gh release delete", "always()", "continue-on-error"):
            self.assertNotIn(forbidden, workflow)

    def test_prerelease_uses_the_actions_installation_token_name_for_git_auth(self):
        workflow = PRERELEASE_WORKFLOW.read_text()
        for name in (
            "Plan the prerelease without publication",
            "Publish the same version after both images succeeded",
        ):
            with self.subTest(step=name):
                block = workflow.split(f"- name: {name}\n", 1)[1].split("      - name:", 1)[0]
                self.assertIn("GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}", block)
                self.assertNotIn("GH_TOKEN:", block)

    def test_full_dependency_audit_is_ungated_and_stops_on_findings(self):
        name = "Audit release dependencies without exclusions"
        script = workflow_script(name, PRERELEASE_WORKFLOW)
        self.assertEqual(script.strip(), "npm --prefix .github/release audit")
        workflow = PRERELEASE_WORKFLOW.read_text()
        block = workflow.split(f"- name: {name}\n", 1)[1].split("      - name:", 1)[0]
        self.assertNotIn("if:", block)
        self.assertNotIn("continue-on-error", block)
        self.assertLess(workflow.index(name), workflow.index("Plan the prerelease without publication"))
        self.assertLess(workflow.index(name), workflow.index("Log in to GHCR"))
        for exit_code in (0, 1):
            result = self.run_step(name, workflow=PRERELEASE_WORKFLOW, audit_exit=exit_code)
            self.assertEqual(result.returncode, exit_code, result.stderr)
            self.assertEqual(self.commands(), [["npm", "--prefix", ".github/release", "audit"]])

    def test_base_checkout_does_not_require_the_uncommitted_hub(self):
        (self.root / "backend").mkdir()
        (self.root / "backend/fixture.go").write_text("package main\n")
        (self.root / "frontend").mkdir()
        for name, command, count in (
            ("Validate backend and hub", "go", 2),
            ("Validate frontend and hub sequentially", "deno", 5),
            ("Validate Compose files", "docker", 2),
        ):
            with self.subTest(name=name):
                result = self.run_step(name, workflow=PRERELEASE_WORKFLOW)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(sum(item[0] == command for item in self.commands()), count)
                self.assertNotIn("hub/", json.dumps(self.commands()))

    def test_hub_checks_are_not_skipped_when_the_module_is_present(self):
        for directory in ("backend", "frontend", "hub/backend", "hub/frontend"):
            (self.root / directory).mkdir(parents=True, exist_ok=True)
        for directory in ("backend", "hub/backend"):
            (self.root / directory / "fixture.go").write_text("package main\n")
        for name, command, count in (
            ("Validate backend and hub", "go", 4),
            ("Validate frontend and hub sequentially", "deno", 10),
            ("Validate Compose files", "docker", 4),
        ):
            with self.subTest(name=name):
                result = self.run_step(name, workflow=PRERELEASE_WORKFLOW)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(sum(item[0] == command for item in self.commands()), count)

    def test_an_incomplete_hub_is_an_error_not_a_silent_skip(self):
        (self.root / "frontend").mkdir()
        (self.root / "hub").mkdir()
        result = self.run_step("Validate frontend and hub sequentially", workflow=PRERELEASE_WORKFLOW)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("hub/frontend", result.stderr)
        self.assertEqual(sum(item[0] == "deno" for item in self.commands()), 5)


if __name__ == "__main__":
    unittest.main()
