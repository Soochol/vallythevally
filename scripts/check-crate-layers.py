#!/usr/bin/env python3
import json
from pathlib import Path
import subprocess
import sys


ROOT = Path(__file__).resolve().parent.parent
ALLOWLIST = Path(__file__).with_name("crate-layer-allowlist.txt")


def load_metadata(root):
    output = subprocess.run(
        ["cargo", "metadata", "--format-version", "1", "--no-deps", "--locked"],
        cwd=root, check=True, capture_output=True, text=True,
    ).stdout
    return json.loads(output)


def violations(metadata):
    members = set(metadata["workspace_members"])
    packages = [p for p in metadata["packages"] if p["id"] in members]
    binary_crates = {p["name"] for p in packages if any("bin" in t["kind"] for t in p["targets"])}
    return sorted({
        f"{p['name']} -> {d['name']}"
        for p in packages
        for d in p["dependencies"]
        if d["kind"] is None and d["name"] in binary_crates and d["name"] != p["name"]
    })


def read_allowlist(path):
    lines = [line.strip() for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
    if lines != sorted(set(lines)):
        raise ValueError(f"{path.name}은 중복 없이 정렬돼 있어야 합니다")
    return lines


def compare(found, allowed):
    return sorted(set(found) - set(allowed)), sorted(set(allowed) - set(found))


def main():
    unexpected, stale = compare(violations(load_metadata(ROOT)), read_allowlist(ALLOWLIST))
    for line in unexpected:
        print(f"새 위반: {line} (실행 파일을 가진 크레이트를 normal 의존으로 쓰면 안 됩니다)", file=sys.stderr)
    for line in stale:
        print(f"허용 목록에서 지울 줄: {line} (더는 위반이 아닙니다)", file=sys.stderr)
    if unexpected or stale:
        return 1
    print("크레이트 층 검사 통과")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        print(f"크레이트 층 검사 실패: {error}", file=sys.stderr)
        sys.exit(1)
