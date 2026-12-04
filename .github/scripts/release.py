import argparse
import re
from pathlib import Path


NUMBER = r"(?:0|[1-9][0-9]*)"
RELEASE_TAG = re.compile(
    rf"v{NUMBER}\.{NUMBER}\.{NUMBER}(?:-(?P<channel>alpha|beta|canary)\.[1-9][0-9]*)?"
)
VERSION_MARKER = "${HONNE_VERSION:?Set HONNE_VERSION in .env}"


def release_channel(version: str) -> str:
    match = RELEASE_TAG.fullmatch(version)
    if match is None:
        raise ValueError(
            "expected vX.Y.Z or vX.Y.Z-{alpha,beta,canary}.N; "
            "N must be positive and numbers must not have leading zeroes"
        )
    return match.group("channel") or "stable"


def render_assets(version: str, compose: str, environment: str) -> tuple[str, str]:
    release_channel(version)
    if compose.count(VERSION_MARKER) != 2:
        raise ValueError("expected two version markers in release Compose")
    pinned_compose = compose.replace(VERSION_MARKER, version)
    for service in ("backend", "frontend"):
        expected = f"image: ghcr.io/gmkonan/honne-{service}:{version}"
        if sum(line.strip() == expected for line in pinned_compose.splitlines()) != 1:
            raise ValueError(f"expected pinned {service} image in release Compose")
    environment_lines = [
        line for line in environment.splitlines()
        if line != "# Keep backend and frontend on the same immutable release tag."
        and not line.startswith("HONNE_VERSION=")
    ]
    return pinned_compose, "\n".join(environment_lines).lstrip() + "\n"


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Validate release tags and prepare version-pinned assets locally."
    )
    parser.add_argument("command", choices=("classify", "assets", "verify-assets"))
    parser.add_argument("version")
    args = parser.parse_args()
    try:
        channel = release_channel(args.version)
        if args.command == "classify":
            print(f"channel={channel}")
            return
        compose, environment = render_assets(
            args.version,
            Path("deploy/compose.yaml").read_text(),
            Path("deploy/.env.example").read_text(),
        )
        output = Path("release")
        if args.command == "verify-assets":
            for name, expected in (("compose.yaml", compose), ("env.example", environment)):
                if (output / name).read_text() != expected:
                    raise ValueError(f"release/{name} does not match the selected version and templates")
            return
        output.mkdir()
        (output / "compose.yaml").write_text(compose)
        (output / "env.example").write_text(environment)
    except (ValueError, OSError) as error:
        parser.exit(1, f"release: {error}\n")


if __name__ == "__main__":
    main()
