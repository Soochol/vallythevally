import os
from pathlib import Path
import re
import subprocess
import sys


ROOT = Path(__file__).resolve().parent.parent
WEB_ONLY_PREFIXES = ("web/", "docs/")
ROOT_DOCUMENT = re.compile(r"[^/]+\.md")
WEB_INPUTS_OF_RUST = (
    "web/src/api/generated/",
    "web/src/feed/frames.fixture.json",
    "web/src/features/backtest-page/fromScreen/converted.fixture.json",
    "web/src/lib/forbiddenPublicCopy.json",
)


def is_read_by_rust(path):
    return any(path == known or (known.endswith("/") and f"{path}/".startswith(known)) for known in WEB_INPUTS_OF_RUST)


def skips_rust(path):
    return not is_read_by_rust(path) and (path.startswith(WEB_ONLY_PREFIXES) or ROOT_DOCUMENT.fullmatch(path) is not None)


def needs_rust(paths):
    return not paths or not all(skips_rust(path) for path in paths)


def git(root, *arguments):
    return subprocess.run(["git", *arguments], cwd=root, check=True, capture_output=True, text=True).stdout


def merged_paths(root):
    parents = git(root, "rev-list", "--parents", "-n", "1", "HEAD").split()[1:]
    if len(parents) != 2:
        return []
    return [path for path in git(root, "diff", "--name-only", "--no-renames", "-z", "HEAD^1", "HEAD").split("\0") if path]


def outputs(root, selective):
    paths = merged_paths(root) if selective else []
    return {"rust": str(needs_rust(paths)).lower(), "tree": git(root, "rev-parse", "HEAD^{tree}").strip()}


def main():
    values = outputs(ROOT, os.environ.get("SELECTIVE") == "true")
    lines = "".join(f"{key}={value}\n" for key, value in values.items())
    print(lines, end="")
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        output.write(lines)
    return 0


if __name__ == "__main__":
    sys.exit(main())
