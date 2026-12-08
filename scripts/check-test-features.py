#!/usr/bin/env python3
import hashlib
import json
import os
import shlex
import subprocess
import sys
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
sys.dont_write_bytecode = True

import dev

SHARED_CRATE = "server"
UNIFIER = "crates/test-features/Cargo.toml"


def test_commands(config):
    for stage in config["verify"]:
        words = shlex.split(stage["run"])
        if "cargo" not in words:
            continue
        at = words.index("cargo")
        arguments = words[at + 1:]
        if arguments[:1] != ["test"]:
            continue
        wrapper = words[:at]
        if any(word.endswith("scripts/dev.py") for word in wrapper):
            yield stage["name"], dev.cargo_command(arguments, "--bundled" in wrapper)
        else:
            yield stage["name"], ["cargo", *arguments, "--locked"]


def unit_graph(cargo):
    at = cargo.index("--") if "--" in cargo else len(cargo)
    command = [*cargo[:at], "--no-run", "-Z", "unstable-options", "--unit-graph"]
    result = subprocess.run(command, cwd=ROOT, env={**os.environ, "RUSTC_BOOTSTRAP": "1"}, check=True, stdout=subprocess.PIPE)
    graph = json.loads(result.stdout)
    if graph["version"] != 1:
        raise SystemExit(f"지원하지 않는 unit graph 형식: {graph['version']}")
    return graph["units"]


def package_label(unit):
    source, _, fragment = unit["pkg_id"].rpartition("#")
    name, separator, version = fragment.partition("@")
    label = f"{name} {version}" if separator else f"{source.rsplit('/', 1)[-1]} {fragment}"
    return f"{label} {unit['target']['name']} {unit['mode']}"


def shared_closure(units):
    roots = [
        index for index, unit in enumerate(units)
        if unit["target"]["name"] == SHARED_CRATE and unit["target"]["kind"] == ["lib"] and unit["mode"] == "build"
    ]
    seen = {}

    def signature(index):
        if index not in seen:
            unit = units[index]
            own = {key: value for key, value in unit.items() if key != "dependencies"}
            below = sorted(signature(dependency["index"]) for dependency in unit["dependencies"])
            seen[index] = hashlib.sha256(json.dumps([own, below], sort_keys=True).encode()).hexdigest()
        return seen[index]

    identity = sorted(signature(index) for index in roots)
    features = {}
    for index in seen:
        features.setdefault(package_label(units[index]), set()).add(",".join(units[index]["features"]))
    return identity, features


def differences(closures):
    labels = sorted(set().union(*(features for _, features in closures.values())))
    for label in labels:
        variants = {}
        for stage, (_, features) in closures.items():
            variants.setdefault(tuple(sorted(features.get(label, ()))), []).append(stage)
        if len(variants) > 1:
            yield label, variants


def main():
    config = tomllib.loads((ROOT / "chute.toml").read_text())
    closures = {}
    for stage, command in test_commands(config):
        identity, features = shared_closure(unit_graph(command))
        if identity:
            closures[stage] = identity, features
    if not closures:
        raise SystemExit(f"{SHARED_CRATE}를 빌드하는 시험 단계를 찾지 못했습니다")
    if len({tuple(identity) for identity, _ in closures.values()}) == 1:
        print(f"{SHARED_CRATE} 한 벌: {', '.join(closures)}")
        return 0
    print(f"시험 단계마다 {SHARED_CRATE}가 다르게 빌드됩니다. {UNIFIER}와 각 크레이트의 [dev-dependencies]를 맞추세요.", file=sys.stderr)
    for label, variants in differences(closures):
        print(f"  {label}", file=sys.stderr)
        for features, stages in variants.items():
            print(f"    {', '.join(stages)}: {list(features)}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
